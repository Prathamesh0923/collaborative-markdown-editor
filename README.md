![Collaborative Markdown Editor](docs/ui.png)

![Collaborative Markdown Editor](docs/card.png)

# Collaborative Markdown Editor

Several people edit one Markdown document at the same time, see each other's cursors,
and get a live preview. Conflicts are resolved by a sequence CRDT (RGA) written in
this repo, with no external collaboration service or database.

## Features

- Real-time editing over WebSocket, one document per URL (`/d/<name>`)
- Remote cursors and selections with names and colours; they stay attached to the
  right text while others type
- Live preview (raw HTML is escaped); edit / split / preview views
- Offline editing: changes made while disconnected merge on reconnect
- Per-user undo/redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, Ctrl+Y) that leaves others' text alone
- IME composition support, word count, copy link, download `.md`
- Documents persist as JSON files

## Tech stack

Next.js 16 (App Router), React 19, Node.js custom server with `ws`, `markdown-it`,
tests with the built-in `node:test`.

## Setup

Needs Node.js 20.9 or newer.

```bash
npm install
```

## Run

```bash
npm run dev                  # development
npm run build && npm start   # production
npm test                     # tests
```

Open http://127.0.0.1:3000.

Configuration is optional; see `.env.example` (`PORT`, `HOST`, `DATA_DIR`,
`ALLOWED_ORIGINS`). To use a `.env` file: `node --env-file=.env server.js`.

## Example usage

1. Open http://127.0.0.1:3000/d/notes in two browser windows.
2. Type `# Meeting notes` in one. The other updates and shows your cursor.
3. Select some text; the other window highlights it in your colour.
4. Stop the server, type in both windows, start it again: both sets of edits merge.

To share on a local network, run `HOST=0.0.0.0 npm start` (read the limits below first).

## How conflict resolution works

- Each character has a unique id `(counter, clientId)` and records which character
  it was typed after. Counters are Lamport clocks.
- To integrate an insert, start after its parent and skip characters with greater
  ids. Every replica therefore picks the same order for concurrent inserts.
- Deletes leave tombstones, so later operations can still refer to them.
- Cursors are sent as character ids, not numeric positions.
- On (re)connect the client merges the server snapshot and sends whatever the server
  lacks. Operations are idempotent, so resending is safe.

| Path | Purpose |
|---|---|
| `lib/crdt.js` | RGA CRDT |
| `lib/history.js` | per-user undo/redo |
| `lib/syncClient.js` | client replica, presence, reconnect |
| `server/` | WebSocket rooms, validation, persistence |
| `components/` | editor, preview, cursor overlay |

## Limits

- **No authentication.** Anyone who can reach the server and knows a document name
  can read and edit it. Do not expose it publicly as is.
- One server process only (rooms are held in memory).
- Tombstones are never compacted; a document is capped at 200,000 characters
  including deleted ones.
- Offline edits live in the open tab; closing it before reconnecting loses them.
- Preview images load from whatever URL the Markdown names.