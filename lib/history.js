// Per-user undo/redo: only ever reverts your own edits, never a collaborator's.
import { keyOf } from './crdt.js';

export class History {
  constructor(doc, limit = 200) {
    this.doc = doc;
    this.limit = limit;
    this.undoStack = [];
    this.redoStack = [];
    this.revived = new Map(); // old char key -> id it was re-inserted as
    this.lastPush = 0;
  }

  /** Record the ops of one local edit. Quick successive typing is grouped. */
  record(ops, now = Date.now()) {
    if (!ops.length) return;
    const typing = ops.length === 1 && ops[0].t === 'i' && [...ops[0].text].length === 1 && ops[0].text !== '\n';
    const top = this.undoStack.at(-1);
    if (typing && top?.typing && now - this.lastPush < 800) {
      top.ops.push(...ops);
    } else {
      this.undoStack.push({ ops: [...ops], typing });
      if (this.undoStack.length > this.limit) this.undoStack.shift();
    }
    this.lastPush = now;
    this.redoStack = [];
  }

  undo() {
    return this.#revert(this.undoStack, this.redoStack);
  }

  redo() {
    return this.#revert(this.redoStack, this.undoStack);
  }

  #resolve(id) {
    let current = id;
    while (this.revived.has(keyOf(current))) current = this.revived.get(keyOf(current));
    return current;
  }

  /** Apply the inverse of the top entry; returns the ops to broadcast. */
  #revert(from, to) {
    const entry = from.pop();
    if (!entry) return [];
    const doc = this.doc;
    const inverse = [];

    // Undo insertions by deleting those characters.
    for (const op of entry.ops) {
      if (op.t !== 'i') continue;
      let n = op.id[0];
      for (const _ of op.text) {
        const id = this.#resolve([n++, op.id[1]]);
        if (!doc.byKey.get(keyOf(id))?.deleted) {
          const del = { t: 'd', id };
          doc.apply(del);
          inverse.push(del);
        }
      }
    }

    // Undo deletions by re-inserting each contiguous run after its tombstones.
    const wanted = new Set(
      entry.ops.filter((o) => o.t === 'd').map((o) => doc.byKey.get(keyOf(this.#resolve(o.id)))),
    );
    if (wanted.size) {
      const runs = [];
      let run = [];
      for (const node of doc.nodes) {
        if (wanted.has(node) && node.deleted) run.push(node);
        else if (run.length) {
          runs.push(run);
          run = [];
        }
      }
      if (run.length) runs.push(run);
      for (const nodes of runs) {
        const op = {
          t: 'i',
          id: [doc.clock + 1, doc.clientId],
          after: nodes.at(-1).id,
          text: nodes.map((x) => x.ch).join(''),
        };
        doc.apply(op);
        nodes.forEach((x, i) => this.revived.set(keyOf(x.id), [op.id[0] + i, op.id[1]]));
        inverse.push(op);
      }
    }

    if (inverse.length) to.push({ ops: inverse, typing: false });
    this.lastPush = 0;
    return inverse;
  }
}
