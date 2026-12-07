// Next.js and the collaboration WebSocket on one port.
import { createServer } from 'node:http';
import next from 'next';
import { createCollabServer } from './server/collab.js';

const dev = process.argv.includes('--dev');
const port = Number(process.env.PORT) || 3000;
const hostname = process.env.HOST || '127.0.0.1';

const collab = createCollabServer({
  dataDir: process.env.DATA_DIR || './data',
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
});

const server = createServer();
const app = next({ dev, hostname, port, httpServer: server });
await app.prepare();
const handle = app.getRequestHandler();
const upgrade = app.getUpgradeHandler();

server.on('request', (req, res) => handle(req, res));
server.on('upgrade', (req, socket, head) => {
  if (!collab.handleUpgrade(req, socket, head) && dev) upgrade(req, socket, head);
});
server.listen(port, hostname, () => console.log(`Ready on http://${hostname}:${port}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await collab.close().catch((err) => console.error('save failed:', err.message));
    process.exit(0);
  });
}
