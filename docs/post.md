In a collaborative editor, "cursor at position 42" stops being true as soon as someone else types.

I built a collaborative Markdown editor: several people edit one document, see each other's cursors and selections, and get a live preview. It runs on Next.js and a Node WebSocket server, with a sequence CRDT (RGA) written from scratch.

Every character has a permanent id made of a Lamport counter and a client id. Cursors are sent as those ids, not as numeric offsets. Each replica resolves the id to a position in its own copy of the text, so a remote caret stays attached to the right place. Deleted characters remain as tombstones, so an anchor still resolves after its character is gone.

The same ids make per-user undo work. Undo reverts only your own operations and leaves other people's text alone. Reconnecting is also simple: merge the server snapshot, then send whatever the server lacks. Operations are idempotent, so resending is safe.

The trade-offs: tombstones are never compacted, rooms live in a single process, and there is no authentication yet.

#CRDT #JavaScript #NextJS #WebSockets #DistributedSystems
