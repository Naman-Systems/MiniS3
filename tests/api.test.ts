// End-to-end HTTP API tests.
// Each test starts a real temporary Express app and validates behavior across
// routing, storage, metadata, chunk sessions, and the CDN cache.
import { promises as fs } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createApp, type App } from '../src/server.js';

let dataDir: string;
let app: App;
let server: Server;
let baseUrl: string;

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(tmpdir(), 'minis3-api-'));
  app = await createApp({ dataDir, cacheEntries: 16 });
  await new Promise<void>((resolve) => {
    server = app.express.listen(0, resolve);
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  app.close();
  await fs.rm(dataDir, { recursive: true, force: true });
});

async function upload(filename: string, body: string) {
  const res = await fetch(`${baseUrl}/files`, {
    method: 'POST',
    headers: { 'x-filename': filename, 'content-type': 'text/plain' },
    body,
  });
  return res.json() as Promise<{ id: number; hash: string }>;
}

describe('MiniS3 API', () => {
  it('stores one blob but two metadata rows for identical content', async () => {
    const a = await upload('report-final.txt', 'identical bytes');
    const b = await upload('report-copy.txt', 'identical bytes');

    expect(a.hash).toBe(b.hash);

    const files = await (await fetch(`${baseUrl}/files`)).json();
    expect(files).toHaveLength(2);

    // Check disk directly: exactly one blob file under the shard directory.
    const shard = path.join(dataDir, 'blobs', a.hash.slice(0, 2));
    expect(await fs.readdir(shard)).toHaveLength(1);
  });

  it('preserves JSON filename and content type when starting a chunked upload', async () => {
    const created = await (
      await fetch(`${baseUrl}/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename: 'preserved.txt', contentType: 'text/plain' }),
      })
    ).json();

    await fetch(`${baseUrl}/uploads/${created.id}/chunks/0`, {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: 'preserved content',
    });
    const committed = await (
      await fetch(`${baseUrl}/uploads/${created.id}/complete`, { method: 'POST' })
    ).json();

    expect(committed.filename).toBe('preserved.txt');
    expect(committed.content_type).toBe('text/plain');
  });

  it('reassembles a chunked upload to the same hash as the whole file', async () => {
    const whole = 'x'.repeat(5000);
    const direct = await upload('whole.txt', whole);

    const created = await (
      await fetch(`${baseUrl}/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename: 'chunked.txt', contentType: 'text/plain' }),
      })
    ).json();

    const parts = [whole.slice(0, 2000), whole.slice(2000, 4000), whole.slice(4000)];
    for (let i = 0; i < parts.length; i++) {
      await fetch(`${baseUrl}/uploads/${created.id}/chunks/${i}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: parts[i],
      });
    }
    const committed = await (
      await fetch(`${baseUrl}/uploads/${created.id}/complete`, { method: 'POST' })
    ).json();

    expect(committed.hash).toBe(direct.hash);
  });

  it('serves a MISS then a HIT for repeat downloads', async () => {
    const file = await upload('cached.txt', 'download me');

    const first = await fetch(`${baseUrl}/blobs/${file.hash}`);
    const second = await fetch(`${baseUrl}/blobs/${file.hash}`);

    expect(first.headers.get('x-cache')).toBe('MISS');
    expect(second.headers.get('x-cache')).toBe('HIT');
    expect(await second.text()).toBe('download me');
  });

  it('keeps a shared blob alive until the last reference is deleted', async () => {
    const a = await upload('keep-a.txt', 'shared blob');
    const b = await upload('keep-b.txt', 'shared blob');
    const blobPath = path.join(dataDir, 'blobs', a.hash.slice(0, 2), a.hash.slice(2));

    await fetch(`${baseUrl}/files/${a.id}`, { method: 'DELETE' });
    expect(await fs.stat(blobPath)).toBeTruthy();

    await fetch(`${baseUrl}/files/${b.id}`, { method: 'DELETE' });
    await expect(fs.stat(blobPath)).rejects.toThrow();
  });
});
