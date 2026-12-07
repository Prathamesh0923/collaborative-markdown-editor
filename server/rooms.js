// In-memory rooms backed by one JSON file each.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RGA } from '../lib/crdt.js';

export class RoomStore {
  constructor(dataDir, { saveDelayMs = 500 } = {}) {
    this.dataDir = dataDir;
    this.saveDelayMs = saveDelayMs;
    this.rooms = new Map(); // name -> Promise<room>
  }

  get(name) {
    let room = this.rooms.get(name);
    if (!room) {
      room = this.#load(name);
      this.rooms.set(name, room);
      room.catch(() => this.rooms.delete(name));
    }
    return room;
  }

  #file(name) {
    // Hex keeps names that differ only by case apart on any filesystem.
    return path.join(this.dataDir, `${Buffer.from(name).toString('hex')}.json`);
  }

  async #load(name) {
    const room = { name, doc: new RGA(), clients: new Map(), dirty: false, timer: null, saving: Promise.resolve() };
    try {
      room.doc.merge(JSON.parse(await readFile(this.#file(name), 'utf8')).snapshot);
    } catch (err) {
      // A missing file is a new room. Anything else must not be silently overwritten.
      if (err.code !== 'ENOENT') throw err;
    }
    return room;
  }

  markDirty(room) {
    room.dirty = true;
    room.timer ??= setTimeout(() => {
      this.save(room).catch((err) => console.error(`save failed for ${room.name}:`, err.message));
    }, this.saveDelayMs);
  }

  save(room) {
    clearTimeout(room.timer);
    room.timer = null;
    room.saving = room.saving.catch(() => {}).then(async () => {
      if (!room.dirty) return;
      room.dirty = false;
      try {
        await mkdir(this.dataDir, { recursive: true });
        const file = this.#file(room.name);
        await writeFile(`${file}.tmp`, JSON.stringify({ room: room.name, snapshot: room.doc.snapshot() }));
        await rename(`${file}.tmp`, file); // atomic replace
      } catch (err) {
        room.dirty = true;
        throw err;
      }
    });
    return room.saving;
  }

  /** Save and drop a room once nobody is in it. */
  async release(room) {
    await this.save(room);
    if (!room.clients.size && !room.dirty) this.rooms.delete(room.name);
  }

  async flush() {
    for (const pending of [...this.rooms.values()]) await this.save(await pending);
  }
}
