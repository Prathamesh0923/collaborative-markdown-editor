// WebSocket collaboration endpoint: /ws?room=<name>
import { WebSocketServer } from 'ws';
import {
  MAX_DOC_NODES, MAX_MESSAGE_BYTES, MAX_OPS_PER_MESSAGE, ROOM_PATTERN,
  isOp, sanitizeCursor, sanitizeUser,
} from '../lib/protocol.js';
import { RoomStore } from './rooms.js';

const MAX_CLIENTS_PER_ROOM = 50;

export function originAllowed(req, extra = []) {
  const { origin, host } = req.headers;
  if (!origin) return true; // non-browser clients
  if (extra.includes(origin)) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function createCollabServer({ dataDir, allowedOrigins = [], saveDelayMs, heartbeatMs = 30_000 }) {
  const store = new RoomStore(dataDir, { saveDelayMs });
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  let nextId = 1;

  const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
  const broadcast = (room, from, msg) => {
    const data = JSON.stringify(msg);
    for (const [ws, peer] of room.clients) {
      if (ws !== from && peer && ws.readyState === 1) ws.send(data);
    }
  };
  const fail = (ws, message) => {
    send(ws, { type: 'error', message });
    ws.close(1008);
  };

  function onConnection(ws, roomName) {
    const id = String(nextId++);
    let room = null;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('error', () => {});

    const ready = store.get(roomName).then((loaded) => {
      if (ws.readyState !== 1) return;
      if (loaded.clients.size >= MAX_CLIENTS_PER_ROOM) return fail(ws, 'Room is full');
      room = loaded;
      store.rooms.set(roomName, Promise.resolve(room));
      room.clients.set(ws, null);
    }).catch((err) => {
      console.error(`could not load room ${roomName}:`, err.message);
      fail(ws, 'Could not load document');
    });

    ws.on('message', async (data) => {
      await ready; // resolves in arrival order
      if (!room || ws.readyState !== 1) return;
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return fail(ws, 'Invalid JSON');
      }
      const peer = room.clients.get(ws);

      if (msg?.type === 'join' && !peer) {
        const joined = { id, user: sanitizeUser(msg.user), cursor: null };
        const peers = [...room.clients.values()].filter(Boolean);
        room.clients.set(ws, joined);
        send(ws, { type: 'init', snapshot: room.doc.snapshot(), peers });
        broadcast(room, ws, { type: 'peer', peer: joined });
      } else if (!peer) {
        fail(ws, 'Join first');
      } else if (msg?.type === 'ops') {
        const { ops } = msg;
        if (!Array.isArray(ops) || ops.length > MAX_OPS_PER_MESSAGE || !ops.every(isOp)) {
          return fail(ws, 'Invalid operations');
        }
        const added = ops.reduce((sum, op) => sum + (op.text?.length ?? 0), 0);
        if (room.doc.nodes.length + added > MAX_DOC_NODES) return fail(ws, 'Document size limit reached');
        // Clients always send in causal order, so a missing dependency is a bad client.
        const accepted = [];
        for (const op of ops) {
          if (!room.doc.apply(op)) {
            room.doc.pending.pop();
            break;
          }
          accepted.push(op);
        }
        if (accepted.length) {
          store.markDirty(room);
          broadcast(room, ws, { type: 'ops', ops: accepted });
        }
        if (accepted.length < ops.length) fail(ws, 'Operation out of order');
      } else if (msg?.type === 'cursor') {
        peer.cursor = sanitizeCursor(msg.cursor);
        broadcast(room, ws, { type: 'peer', peer });
      } else if (msg?.type === 'user') {
        peer.user = sanitizeUser(msg.user);
        broadcast(room, ws, { type: 'peer', peer });
      }
    });

    ws.on('close', () => {
      if (!room) return;
      const peer = room.clients.get(ws);
      room.clients.delete(ws);
      if (peer) broadcast(room, ws, { type: 'leave', id });
      if (!room.clients.size) {
        store.release(room).catch((err) => console.error('save failed:', err.message));
      }
    });
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) ws.terminate();
      else {
        ws.isAlive = false;
        ws.ping();
      }
    }
  }, heartbeatMs);
  heartbeat.unref();

  return {
    store,
    /** Handle an HTTP upgrade. Returns false if the path is not ours. */
    handleUpgrade(req, socket, head) {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname !== '/ws') return false;
      const room = url.searchParams.get('room') ?? '';
      if (!ROOM_PATTERN.test(room) || !originAllowed(req, allowedOrigins)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return true;
      }
      wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, room));
      return true;
    },
    async close() {
      clearInterval(heartbeat);
      for (const ws of wss.clients) ws.terminate();
      await store.flush();
    },
  };
}
