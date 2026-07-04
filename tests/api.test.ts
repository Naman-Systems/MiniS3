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
  app = await createApp({ dataDir });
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

  it('serves the stored content back on download', async () => {
    const file = await upload('download.txt', 'download me');

    const res = await fetch(`${baseUrl}/blobs/${file.hash}`);

    expect(await res.text()).toBe('download me');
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
