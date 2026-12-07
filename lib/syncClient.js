// Framework-agnostic client replica: local edits, remote ops, presence, reconnect.
import { RGA } from './crdt.js';
import { History } from './history.js';
import { diffText } from './textops.js';
import { batchOps, splitOp, MAX_DOC_NODES } from './protocol.js';

export function randomClientId() {
  return Array.from(globalThis.crypto.getRandomValues(new Uint8Array(8)), (b) =>
    b.toString(16).padStart(2, '0')).join('');
}

export class SyncClient {
  constructor({ url, user, WebSocketImpl = globalThis.WebSocket, onChange = () => {}, reconnectMs = 1000 }) {
    this.url = url;
    this.user = user;
    this.WS = WebSocketImpl;
    this.onChange = onChange;
    this.reconnectMs = reconnectMs;
    this.doc = new RGA(randomClientId());
    this.history = new History(this.doc);
    this.peers = new Map(); // connection id -> { user, cursor }
    this.status = 'offline';
    this.error = null;
    this.cursor = null;
    this.synced = false; // true once the current socket has received the room state
    this.paused = false;
    this.inbox = [];
    this.closed = false;
  }

  connect() {
    this.closed = false;
    this.#setStatus('connecting');
    const ws = new this.WS(this.url);
    this.ws = ws;
    ws.onopen = () => this.#send({ type: 'join', user: this.user });
    ws.onmessage = (event) => {
      if (ws !== this.ws) return;
      this.inbox.push(JSON.parse(String(event.data)));
      if (!this.paused) this.#drain();
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.synced = false;
      this.inbox = [];
      this.peers.clear();
      this.#setStatus('offline');
      if (!this.closed) this.timer = setTimeout(() => this.connect(), this.reconnectMs);
    };
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.ws?.close();
  }

  /** Hold remote messages (used during IME composition). */
  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this.#drain();
  }

  get text() {
    return this.doc.toString();
  }

  /** Turn "the textarea now reads `value`" into CRDT operations. */
  setText(value, caret) {
    const change = diffText(this.text, value, caret);
    if (!change) return;
    const ops = change.remove ? this.doc.delete(change.index, change.remove) : [];
    if (change.insert) {
      if (this.doc.nodes.length + change.insert.length > MAX_DOC_NODES) {
        this.error = 'Document size limit reached';
      } else {
        ops.push(this.doc.insert(change.index, change.insert));
      }
    }
    this.history.record(ops);
    this.#publish(ops);
    this.onChange({ local: true });
  }

  /** Undo/redo own edits. Returns the offset to place the caret at, or null. */
  undo() {
    return this.#replay(this.history.undo());
  }

  redo() {
    return this.#replay(this.history.redo());
  }

  #replay(ops) {
    if (!ops.length) return null;
    this.#publish(ops);
    this.onChange({ local: false });
    const last = ops.at(-1);
    if (last.t === 'd') return this.doc.offsetOf(last.id);
    return this.doc.offsetOf([last.id[0] + [...last.text].length - 1, last.id[1]]);
  }

  setCursor(start, end, backward = false) {
    const [a, h] = backward ? [end, start] : [start, end];
    const cursor = { anchor: this.doc.anchorAt(a), head: this.doc.anchorAt(h) };
    if (JSON.stringify(cursor) === JSON.stringify(this.cursor)) return;
    this.cursor = cursor;
    if (this.synced) this.#send({ type: 'cursor', cursor });
  }

  setUser(user) {
    this.user = user;
    if (this.synced) this.#send({ type: 'user', user });
  }

  /** Remote cursors resolved to offsets in the current text. */
  remoteCursors() {
    const out = [];
    for (const [id, peer] of this.peers) {
      if (!peer.cursor) continue;
      const anchor = this.doc.offsetOf(peer.cursor.anchor);
      const head = this.doc.offsetOf(peer.cursor.head);
      if (anchor === null || head === null) continue;
      out.push({ id, ...peer.user, start: Math.min(anchor, head), end: Math.max(anchor, head), head });
    }
    return out;
  }

  // Before the first sync (or while offline) ops stay in the replica and are
  // sent by the state diff performed on (re)connect.
  #publish(ops) {
    if (!this.synced || !ops.length) return;
    for (const batch of batchOps(ops.flatMap((op) => splitOp(op)))) {
      this.#send({ type: 'ops', ops: batch });
    }
  }

  #send(message) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message));
  }

  #setStatus(status) {
    this.status = status;
    this.onChange({ local: false });
  }

  #drain() {
    while (this.inbox.length && !this.paused) this.#handle(this.inbox.shift());
  }

  #handle(msg) {
    switch (msg.type) {
      case 'init': {
        this.doc.merge(msg.snapshot);
        this.peers = new Map(msg.peers.map((p) => [p.id, p]));
        this.synced = true;
        this.error = null;
        this.#publish(this.doc.opsMissingFrom(msg.snapshot));
        if (this.cursor) this.#send({ type: 'cursor', cursor: this.cursor });
        this.status = 'online';
        break;
      }
      case 'ops':
        msg.ops.forEach((op) => this.doc.apply(op));
        break;
      case 'peer':
        this.peers.set(msg.peer.id, msg.peer);
        break;
      case 'leave':
        this.peers.delete(msg.id);
        break;
      case 'error':
        this.error = msg.message;
        this.closed = true; // retrying would only fail again
        break;
    }
    this.onChange({ local: false });
  }
}
