// In-process CDN-style cache.
// LruCache stores hot blobs in memory; CdnCache adds read-through behavior while
// keeping the BlobStore behind a narrow interface.
import type { BlobStore } from '../storage/blobStore.js';

export type CacheStatus = 'HIT' | 'MISS';

// Plain LRU keyed by content hash. A Map keeps insertion order, so the first
// key is always the least-recently-used one — re-inserting on read/write moves
// an entry to the most-recent end.
export class LruCache {
  private readonly map = new Map<string, Buffer>();

  constructor(private readonly maxEntries: number) {}

  get(key: string): Buffer | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: Buffer): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  get size(): number {
    return this.map.size;
  }
}

// A thin CDN-style read-through cache sitting in front of the blob store.
// Nothing in here reaches into how blobs are stored — swap the store out and
// this still works, and deleting this file only costs you the cache.
export class CdnCache {
  constructor(
    private readonly store: BlobStore,
    private readonly cache: LruCache,
  ) {}

  async fetch(hash: string): Promise<{ data: Buffer; status: CacheStatus }> {
    const cached = this.cache.get(hash);
    if (cached !== undefined) return { data: cached, status: 'HIT' };

    const data = await this.store.read(hash);
    this.cache.set(hash, data);
    return { data, status: 'MISS' };
  }

  invalidate(hash: string): void {
    this.cache.delete(hash);
  }
}
