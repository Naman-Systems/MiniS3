// Content-addressable file storage.
// This module owns bytes and disk paths only; it does not know filenames,
// metadata, HTTP, or database records.
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { hashBuffer } from './hash.js';

// Blobs live on disk under <root>/<first 2 hash chars>/<rest of hash>,
// so a bucket with millions of blobs never becomes one giant flat folder.
export class BlobStore {
  constructor(private readonly root: string) {}

  pathForHash(hash: string): string {
    return path.join(this.root, hash.slice(0, 2), hash.slice(2));
  }

  // Returns the content hash, which is the storage key. Writing content that
  // already exists is a no-op on disk — that's how dedup falls out for free.
  async write(data: Buffer): Promise<string> {
    const hash = hashBuffer(data);
    const dest = this.pathForHash(hash);
    if (existsSync(dest)) return hash;

    await fs.mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, data);
    await fs.rename(tmp, dest);
    return hash;
  }

  async read(hash: string): Promise<Buffer> {
    return fs.readFile(this.pathForHash(hash));
  }

  has(hash: string): boolean {
    return existsSync(this.pathForHash(hash));
  }

  async delete(hash: string): Promise<void> {
    const p = this.pathForHash(hash);
    if (existsSync(p)) await fs.unlink(p);
  }
}
