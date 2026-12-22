// BlobStore contract tests.
// These tests verify disk behavior directly: hash keys, sharding, deduplication,
// round trips, and deletion. They do not depend on the HTTP or metadata layers.
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { hashBuffer } from '../src/storage/hash.js';
import { BlobStore } from '../src/storage/blobStore.js';

let root: string;
let store: BlobStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'minis3-blob-'));
  store = new BlobStore(root);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('BlobStore', () => {
  it('uses the content hash as the storage key', async () => {
    const data = Buffer.from('hello world');
    const hash = await store.write(data);

    expect(hash).toBe(hashBuffer(data));
    expect(existsSync(store.pathForHash(hash))).toBe(true);
  });

  it('shards blobs by the first two hash characters', async () => {
    const hash = await store.write(Buffer.from('shard me'));
    const expected = path.join(root, hash.slice(0, 2), hash.slice(2));

    expect(store.pathForHash(hash)).toBe(expected);
  });

  it('stores identical content only once on disk', async () => {
    const data = Buffer.from('the same bytes');
    const first = await store.write(data);
    const second = await store.write(data);

    expect(second).toBe(first);
    const dir = path.join(root, first.slice(0, 2));
    const entries = await fs.readdir(dir);
    expect(entries).toHaveLength(1);
  });

  it('reads back exactly what was written', async () => {
    const data = Buffer.from('round trip payload');
    const hash = await store.write(data);

    expect(await store.read(hash)).toEqual(data);
  });

  it('deletes a blob from disk', async () => {
    const hash = await store.write(Buffer.from('delete me'));
    await store.delete(hash);

    expect(store.has(hash)).toBe(false);
  });
});
