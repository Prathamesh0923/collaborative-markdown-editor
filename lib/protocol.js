// Wire format limits and validation. The server trusts nothing from clients.
export const MAX_MESSAGE_BYTES = 1024 * 1024;
export const MAX_DOC_NODES = 200_000; // includes tombstones
export const MAX_OPS_PER_MESSAGE = 2000;
export const MAX_TEXT_PER_OP = 50_000;
const MAX_COUNTER = 2 ** 40;

export const ROOM_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CLIENT_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

export const isId = (id) =>
  Array.isArray(id) && id.length === 2 &&
  Number.isInteger(id[0]) && id[0] > 0 && id[0] < MAX_COUNTER &&
  typeof id[1] === 'string' && CLIENT_PATTERN.test(id[1]);

export function isOp(op) {
  if (!op || !isId(op.id)) return false;
  if (op.t === 'd') return true;
  return op.t === 'i' && (op.after === null || isId(op.after)) &&
    typeof op.text === 'string' && op.text.length > 0 && op.text.length <= MAX_TEXT_PER_OP;
}

export function sanitizeUser(user) {
  const name = String(user?.name ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 32);
  const color = /^#[0-9a-fA-F]{6}$/.test(user?.color) ? user.color : '#888888';
  return { name: name || 'Anonymous', color };
}

export function sanitizeCursor(cursor) {
  const ok = (a) => a === null || isId(a);
  return cursor && ok(cursor.anchor) && ok(cursor.head)
    ? { anchor: cursor.anchor, head: cursor.head }
    : null;
}

/** Split ops into messages that respect the server limits. */
export function batchOps(ops, maxBytes = MAX_MESSAGE_BYTES / 2) {
  const batches = [];
  let batch = [];
  let size = 0;
  for (const op of ops) {
    const bytes = 80 + (op.text ? op.text.length * 6 : 0);
    if (batch.length && (batch.length >= MAX_OPS_PER_MESSAGE || size + bytes > maxBytes)) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(op);
    size += bytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

/** Break a huge paste into several chained insert ops. */
export function splitOp(op, max = MAX_TEXT_PER_OP) {
  if (op.t !== 'i' || op.text.length <= max) return [op];
  const parts = [];
  let [n] = op.id;
  let after = op.after;
  let chunk = '';
  let count = 0;
  const push = () => {
    parts.push({ t: 'i', id: [n, op.id[1]], after, text: chunk });
    n += count;
    after = [n - 1, op.id[1]];
    chunk = '';
    count = 0;
  };
  for (const ch of op.text) {
    if (chunk.length + ch.length > max) push();
    chunk += ch;
    count++;
  }
  push();
  return parts;
}
