// Cache behavior tests.
// The suite distinguishes disk read-through misses from memory hits and verifies
// least-recently-used eviction independently of HTTP serving.
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CdnCache, LruCache } from '../src/cdn/cacheLayer.js';
import { BlobStore } from '../src/storage/blobStore.js';

let root: string;
let store: BlobStore;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'minis3-cache-'));
  store = new BlobStore(root);
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('CdnCache', () => {
  it('reports MISS on the first fetch and HIT afterwards', async () => {
    const hash = await store.write(Buffer.from('cache me'));
    const cdn = new CdnCache(store, new LruCache(8));

    const first = await cdn.fetch(hash);
    const second = await cdn.fetch(hash);

    expect(first.status).toBe('MISS');
    expect(second.status).toBe('HIT');
    expect(second.data).toEqual(first.data);
  });

  it('goes back to MISS after invalidation', async () => {
    const hash = await store.write(Buffer.from('evict me'));
    const cdn = new CdnCache(store, new LruCache(8));

    await cdn.fetch(hash);
    cdn.invalidate(hash);

    expect((await cdn.fetch(hash)).status).toBe('MISS');
  });
});

describe('LruCache', () => {
  it('evicts the least recently used entry past the cap', () => {
    const cache = new LruCache(2);
    cache.set('a', Buffer.from('a'));
    cache.set('b', Buffer.from('b'));
    cache.get('a'); // 'a' is now most-recently-used, so 'b' should go
    cache.set('c', Buffer.from('c'));

    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(cache.has('c')).toBe(true);
  });
});
