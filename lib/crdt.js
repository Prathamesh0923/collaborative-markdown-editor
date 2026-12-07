// RGA (Replicated Growable Array) sequence CRDT.
//
// Every character has a unique, immutable id [counter, clientId] and remembers the
// id of the character it was typed after. Counters are Lamport clocks, so a
// character's id is always greater than its parent's. Deletes leave tombstones.
//
// Operations:
//   { t: 'i', id: [n, c], after: id | null, text }  chars get ids n, n+1, n+2...
//   { t: 'd', id: [n, c] }
// Operations are idempotent and commute (ops that arrive early are buffered).

export const keyOf = (id) => (id ? `${id[0]}@${id[1]}` : '');

export function compareIds(a, b) {
  if (a[0] !== b[0]) return a[0] - b[0];
  return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0;
}

export class RGA {
  constructor(clientId = 'server') {
    this.clientId = clientId;
    this.clock = 0;
    this.nodes = []; // document order, including tombstones
    this.byKey = new Map();
    this.pending = [];
  }

  toString() {
    let out = '';
    for (const n of this.nodes) if (!n.deleted) out += n.ch;
    return out;
  }

  /** Apply an operation. Returns false if it had to be buffered. */
  apply(op) {
    if (!this.#tryApply(op)) {
      this.pending.push(op);
      return false;
    }
    let progress = true;
    while (progress && this.pending.length) {
      progress = false;
      this.pending = this.pending.filter((p) => {
        const done = this.#tryApply(p);
        progress ||= done;
        return !done;
      });
    }
    return true;
  }

  #tryApply(op) {
    if (op.t === 'd') {
      const node = this.byKey.get(keyOf(op.id));
      if (!node) return false;
      node.deleted = true;
      return true;
    }
    if (op.after && !this.byKey.has(keyOf(op.after))) return false;
    const [start, client] = op.id;
    let parent = op.after;
    let run = [];
    let at = -1;
    const flush = () => {
      if (run.length === 1) this.nodes.splice(at, 0, run[0]);
      else if (run.length) this.nodes = this.nodes.slice(0, at).concat(run, this.nodes.slice(at));
      run = [];
    };
    let n = start;
    for (const ch of op.text) {
      const id = [n++, client];
      const key = keyOf(id);
      if (this.byKey.has(key)) {
        flush();
      } else {
        const node = { id, parent, ch, deleted: false };
        // The rest of a run always sits directly after its predecessor.
        if (!run.length) at = this.#position(parent, id);
        run.push(node);
        this.byKey.set(key, node);
      }
      parent = id;
    }
    flush();
    this.clock = Math.max(this.clock, n - 1);
    return true;
  }

  // RGA rule: start right after the parent, then skip everything with a greater id
  // (concurrent siblings that win the tie, plus their descendants).
  #position(parent, id) {
    let i = parent ? this.nodes.indexOf(this.byKey.get(keyOf(parent))) + 1 : 0;
    while (i < this.nodes.length && compareIds(this.nodes[i].id, id) > 0) i++;
    return i;
  }

  // ---- local editing (offsets are UTF-16, the same as a <textarea>) ----

  /** The visible node ending at or covering `offset`, i.e. the char left of a cursor. */
  anchorAt(offset) {
    let seen = 0;
    let last = null;
    for (const n of this.nodes) {
      if (seen >= offset) break;
      if (n.deleted) continue;
      seen += n.ch.length;
      last = n.id;
    }
    return last;
  }

  /** Current offset of an anchor. Still works after the anchor char is deleted. */
  offsetOf(anchor) {
    if (!anchor) return 0;
    const target = this.byKey.get(keyOf(anchor));
    if (!target) return null;
    let seen = 0;
    for (const n of this.nodes) {
      if (!n.deleted) seen += n.ch.length;
      if (n === target) break;
    }
    return seen;
  }

  insert(offset, text) {
    const op = { t: 'i', id: [this.clock + 1, this.clientId], after: this.anchorAt(offset), text };
    this.apply(op);
    return op;
  }

  delete(offset, length) {
    const ops = [];
    let seen = 0;
    for (const n of this.nodes) {
      if (seen >= offset + length) break;
      if (n.deleted) continue;
      if (seen >= offset) ops.push({ t: 'd', id: n.id });
      seen += n.ch.length;
    }
    ops.forEach((op) => this.apply(op));
    return ops;
  }

  // ---- state transfer ----

  /** Compact snapshot: [n, client, parentN, parentClient, char, deleted] in document order. */
  snapshot() {
    return this.nodes.map((n) => [
      n.id[0], n.id[1], n.parent?.[0] ?? 0, n.parent?.[1] ?? '', n.ch, n.deleted ? 1 : 0,
    ]);
  }

  /** Merge another replica's snapshot into this one. */
  merge(snapshot) {
    // Parents precede children in document order, so this is causally safe.
    // Consecutive chars of one typing run are applied together to stay fast.
    let run = null;
    const flush = () => {
      if (run) this.apply({ t: 'i', id: run.id, after: run.after, text: run.chars.join('') });
      run = null;
    };
    for (const [n, c, pn, pc, ch] of snapshot) {
      if (run && c === run.id[1] && pc === c && pn === n - 1 && n === run.id[0] + run.chars.length) {
        run.chars.push(ch);
        continue;
      }
      flush();
      run = { id: [n, c], after: pn ? [pn, pc] : null, chars: [ch] };
    }
    flush();
    for (const [n, c, , , , deleted] of snapshot) {
      if (deleted) this.apply({ t: 'd', id: [n, c] });
    }
  }

  /** Operations this replica has that `snapshot` is missing (e.g. offline edits). */
  opsMissingFrom(snapshot) {
    const theirs = new Map(snapshot.map((s) => [keyOf([s[0], s[1]]), s[5]]));
    const inserts = [];
    const deletes = [];
    let run = null; // consecutive chars of one typing run travel as one op
    let last = null;
    for (const n of this.#causalOrder()) {
      const key = keyOf(n.id);
      if (n.deleted && !theirs.get(key)) deletes.push({ t: 'd', id: n.id });
      if (theirs.has(key)) continue;
      if (run && n.id[1] === last[1] && n.id[0] === last[0] + 1 && keyOf(n.parent) === keyOf(last)) {
        run.text += n.ch;
      } else {
        run = { t: 'i', id: n.id, after: n.parent, text: n.ch };
        inserts.push(run);
      }
      last = n.id;
    }
    return inserts.concat(deletes);
  }

  // Lamport order: every parent has a smaller id than its children.
  #causalOrder() {
    return [...this.nodes].sort((a, b) => compareIds(a.id, b.id));
  }
}
