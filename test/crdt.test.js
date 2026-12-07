import test from 'node:test';
import assert from 'node:assert/strict';
import { RGA } from '../lib/crdt.js';
import { History } from '../lib/history.js';
import { diffText } from '../lib/textops.js';
import { isOp, splitOp } from '../lib/protocol.js';

const pair = (text) => {
  const a = new RGA('a');
  const b = new RGA('b');
  if (text) b.apply(a.insert(0, text));
  return [a, b];
};

test('concurrent inserts at the same spot converge without interleaving', () => {
  const [a, b] = pair('[]');
  const fromA = a.insert(1, 'hello');
  const fromB = b.insert(1, 'world');
  a.apply(fromB);
  b.apply(fromA);
  assert.equal(a.toString(), b.toString());
  assert.match(a.toString(), /^\[(helloworld|worldhello)\]$/);
});

test('insert inside a concurrently deleted range survives; ops are idempotent', () => {
  const [a, b] = pair('abcdef');
  const dels = a.delete(1, 4);
  const ins = b.insert(3, 'X');
  for (const op of [ins, ins]) a.apply(op);
  for (const op of [...dels, ...dels]) b.apply(op);
  assert.equal(a.toString(), 'aXf');
  assert.equal(b.toString(), 'aXf');
});

test('operations delivered before their dependencies are buffered', () => {
  const a = new RGA('a');
  const first = a.insert(0, 'ab');
  const second = a.insert(2, 'c');
  const [del] = a.delete(0, 1);
  const b = new RGA('b');
  assert.equal(b.apply(del), false);
  assert.equal(b.apply(second), false);
  b.apply(first);
  assert.equal(b.toString(), 'bc');
});

test('randomised concurrent editing converges for three replicas', () => {
  let seed = 42;
  const rand = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const docs = ['a', 'b', 'c'].map((id) => new RGA(id));
  const queues = docs.map(() => [[], [], []]); // queues[to][from], FIFO like TCP
  const deliver = (to, from) => {
    const op = queues[to][from].shift();
    if (op) docs[to].apply(op);
  };
  for (let step = 0; step < 3000; step++) {
    const i = rand(3);
    const doc = docs[i];
    const length = doc.toString().length;
    const ops = length && rand(3) === 0
      ? doc.delete(rand(length), 1 + rand(3))
      : [doc.insert(rand(length + 1), 'xyz\n'.slice(0, 1 + rand(4)))];
    docs.forEach((_, to) => to !== i && queues[to][i].push(...ops));
    deliver(rand(3), rand(3));
  }
  for (let to = 0; to < 3; to++) for (let from = 0; from < 3; from++) while (queues[to][from].length) deliver(to, from);
  assert.ok(docs[0].toString().length > 100);
  assert.equal(docs[1].toString(), docs[0].toString());
  assert.equal(docs[2].toString(), docs[0].toString());
  assert.ok(docs.every((d) => d.pending.length === 0));

  const fresh = new RGA('d');
  fresh.merge(docs[0].snapshot());
  assert.deepEqual(fresh.snapshot(), docs[0].snapshot());
});

test('diverged replicas reconcile through snapshot merge and missing ops', () => {
  const [a, server] = pair('shared text');
  a.insert(0, 'offline ');
  a.delete(a.toString().length - 5, 5);
  server.insert(server.toString().length, ' online');
  const snap = server.snapshot();
  a.merge(snap);
  const missing = a.opsMissingFrom(snap);
  assert.equal(missing.filter((op) => op.t === 'i').length, 1); // "offline " is one run
  missing.forEach((op) => server.apply(op));
  assert.equal(server.toString(), a.toString());
  assert.equal(a.toString(), 'offline shared online');
});

test('cursor anchors follow remote edits, including emoji', () => {
  const [a, b] = pair('one 😀 two');
  const anchor = a.anchorAt('one 😀'.length);
  a.apply(b.insert(0, '>> '));
  assert.equal(a.offsetOf(anchor), '>> one 😀'.length);
  b.delete('>> one '.length, 2).forEach((op) => a.apply(op));
  assert.equal(a.offsetOf(anchor), '>> one '.length);
});

test('diffText uses the caret and keeps surrogate pairs whole', () => {
  assert.deepEqual(diffText('aaa', 'aaaa', 2), { index: 1, remove: 0, insert: 'a' });
  assert.deepEqual(diffText('x😀y', 'x😁y', 3), { index: 1, remove: 2, insert: '😁' });
  assert.equal(diffText('same', 'same'), null);
});

test('undo and redo only affect the local user', () => {
  const [a, b] = pair('base ');
  const history = new History(a);
  const send = (ops) => ops.forEach((op) => b.apply(op));
  const typed = [a.insert(5, 'mine')];
  history.record(typed);
  send(typed);
  a.apply(b.insert(0, 'theirs '));
  const removed = a.delete(a.toString().indexOf('mine'), 4);
  history.record(removed);
  send(removed);

  send(history.undo()); // restore "mine"
  assert.equal(a.toString(), 'theirs base mine');
  send(history.undo()); // remove "mine" again, even though it was re-inserted
  assert.equal(a.toString(), 'theirs base ');
  send(history.redo());
  assert.equal(a.toString(), 'theirs base mine');
  assert.equal(b.toString(), a.toString());
});

test('large pastes split into valid ops and bad ops are rejected', () => {
  const op = { t: 'i', id: [1, 'a'], after: null, text: 'ab😀cd'.repeat(10) };
  const doc = new RGA('b');
  const parts = splitOp(op, 7);
  assert.ok(parts.length > 1 && parts.every(isOp));
  parts.forEach((p) => doc.apply(p));
  assert.equal(doc.toString(), op.text);
  assert.equal(isOp({ t: 'i', id: [-1, 'a'], after: null, text: 'x' }), false);
  assert.equal(isOp({ t: 'x', id: [1, 'a'] }), false);
});
