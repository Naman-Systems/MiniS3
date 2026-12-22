// Chunk-session contract tests.
// These tests cover index-based reassembly, gap rejection, and cleanup of
// abandoned temporary upload data.
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ChunkSessionManager } from '../src/upload/chunkSession.js';
import { hashBuffer } from '../src/storage/hash.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(tmpdir(), 'minis3-session-'));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('ChunkSessionManager', () => {
  it('reassembles chunks in order to the original content', async () => {
    const manager = new ChunkSessionManager(root);
    const original = Buffer.from('a'.repeat(1000) + 'b'.repeat(1000) + 'c'.repeat(500));
    const chunks = [original.subarray(0, 1000), original.subarray(1000, 2000), original.subarray(2000)];

    const session = await manager.create('big.bin', 'application/octet-stream');
    // Deliberately upload out of order to prove ordering is by index, not arrival.
    await manager.saveChunk(session.id, 2, chunks[2]);
    await manager.saveChunk(session.id, 0, chunks[0]);
    await manager.saveChunk(session.id, 1, chunks[1]);

    const assembled = await manager.assemble(session.id);

    expect(assembled).toEqual(original);
    expect(hashBuffer(assembled)).toBe(hashBuffer(original));
  });

  it('refuses to assemble when a chunk is missing', async () => {
    const manager = new ChunkSessionManager(root);
    const session = await manager.create('gap.bin', 'application/octet-stream');
    await manager.saveChunk(session.id, 0, Buffer.from('start'));
    await manager.saveChunk(session.id, 2, Buffer.from('end'));

    await expect(manager.assemble(session.id)).rejects.toThrow(/missing chunk 1/);
  });

  it('refuses to assemble a session without any chunks', async () => {
    const manager = new ChunkSessionManager(root);
    const session = await manager.create('empty.bin', 'application/octet-stream');

    await expect(manager.assemble(session.id)).rejects.toThrow(/has no chunks/);
  });

  it('removes an abandoned session and its temp files on cleanup', async () => {
    const manager = new ChunkSessionManager(root, 0);
    const session = await manager.create('dropped.bin', 'application/octet-stream');
    await manager.saveChunk(session.id, 0, Buffer.from('orphan'));
    expect(existsSync(session.dir)).toBe(true);

    const removed = await manager.cleanupExpired();

    expect(removed).toBe(1);
    expect(manager.get(session.id)).toBeUndefined();
    expect(existsSync(session.dir)).toBe(false);
  });
});
