import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createCollabServer } from '../server/collab.js';
import { SyncClient } from '../lib/syncClient.js';

async function start(dataDir, port = 0) {
  const collab = createCollabServer({ dataDir, saveDelayMs: 10 });
  const server = createServer();
  server.on('upgrade', (req, socket, head) => collab.handleUpgrade(req, socket, head));
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    async stop() {
      await collab.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function until(check, label) {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const client = (port, name) => {
  const c = new SyncClient({
    url: `ws://127.0.0.1:${port}/ws?room=test`,
    user: { name, color: '#ff0000' },
    WebSocketImpl: WebSocket,
    reconnectMs: 50,
  });
  c.connect();
  return c;
};

test('clients sync text and cursors, merge offline edits and persist', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'collab-'));
  let server = await start(dir);
  const { port } = server;
  const alice = client(port, 'Alice');
  const bob = client(port, 'Bob');
  t.after(async () => {
    alice.close();
    bob.close();
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });

  await until(() => alice.synced && bob.synced && alice.peers.size === 1, 'join');
  alice.setText('# Title\n');
  await until(() => bob.text === '# Title\n', 'first edit');

  bob.setCursor(2, 7);
  await until(() => alice.remoteCursors().length === 1, 'cursor');
  alice.setText('intro\n# Title\n', 6);
  const [cursor] = alice.remoteCursors();
  assert.equal(alice.text.slice(cursor.start, cursor.end), 'Title');

  await until(() => bob.text === alice.text, 'second edit');
  await server.stop();
  await until(() => !alice.synced && !bob.synced, 'disconnect');
  alice.setText(`${alice.text}from alice\n`);
  bob.setText(`from bob\n${bob.text}`);
  server = await start(dir, port); // fresh process state, loaded from disk
  const expected = 'from bob\nintro\n# Title\nfrom alice\n';
  await until(() => alice.text === expected && bob.text === expected, 'offline merge');

  const carol = client(port, 'Carol');
  await until(() => carol.text === expected, 'late joiner');
  carol.close();
});

test('rejects foreign origins, bad rooms and malformed operations', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'collab-'));
  const server = await start(dir);
  t.after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const url = `ws://127.0.0.1:${server.port}/ws?room=`;
  const refused = (ws) => new Promise((resolve) => {
    ws.on('open', () => resolve(false));
    ws.on('error', () => resolve(true));
  });
  assert.ok(await refused(new WebSocket(`${url}ok`, { origin: 'http://evil.example' })));
  assert.ok(await refused(new WebSocket(`${url}..%2Fetc`)));

  const ws = new WebSocket(`${url}ok`);
  const replies = [];
  ws.on('message', (d) => replies.push(JSON.parse(d)));
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'join', user: {} }));
  ws.send(JSON.stringify({ type: 'ops', ops: [{ t: 'i', id: 'nope', text: 'x' }] }));
  await new Promise((resolve) => ws.on('close', resolve));
  assert.deepEqual(replies.map((r) => r.type), ['init', 'error']);
});
