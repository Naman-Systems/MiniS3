// Application assembly and HTTP boundary.
// This file creates dependencies, registers routes, and adapts HTTP requests
// to the storage, metadata, cache, and chunk-session abstractions below.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import express from 'express';
import type { Express } from 'express';

import { CdnCache, LruCache } from './cdn/cacheLayer.js';
import { MetadataDb } from './metadata/metadataDb.js';
import { BlobStore } from './storage/blobStore.js';
import { ChunkSessionManager } from './upload/chunkSession.js';
import { createUploadRouter } from './upload/uploadController.js';

export interface AppConfig {
  dataDir: string;
  cacheEntries?: number;
  sessionTtlMs?: number;
}

export interface App {
  express: Express;
  blobStore: BlobStore;
  metadata: MetadataDb;
  cdn: CdnCache;
  sessions: ChunkSessionManager;
  close: () => void;
}

const DEFAULT_CACHE_ENTRIES = 128;

export async function createApp(config: AppConfig): Promise<App> {
  const blobsDir = path.join(config.dataDir, 'blobs');
  const tmpDir = path.join(config.dataDir, 'tmp');
  await fs.mkdir(blobsDir, { recursive: true });
  await fs.mkdir(tmpDir, { recursive: true });

  const blobStore = new BlobStore(blobsDir);
  const metadata = new MetadataDb(path.join(config.dataDir, 'metadata.db'));
  const cdn = new CdnCache(
    blobStore,
    new LruCache(config.cacheEntries ?? DEFAULT_CACHE_ENTRIES),
  );
  const sessions = new ChunkSessionManager(tmpDir, config.sessionTtlMs);

  const app = express();

  // Parse JSON separately before the binary routes. The global raw parser must
  // not consume upload-session JSON, or filename/contentType would be lost.
  app.use(express.json({ limit: '1mb' }));
  app.use('/files', express.raw({ type: () => true, limit: '1gb' }));
  app.use('/uploads/:id/chunks/:index', express.raw({ type: () => true, limit: '1gb' }));

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.use(createUploadRouter({ blobStore, metadata, sessions }));

  app.get('/files', (_req, res) => {
    res.json(metadata.listFiles());
  });

  app.get('/files/:id', (req, res) => {
    const record = metadata.getFile(Number(req.params.id));
    if (!record) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    res.json(record);
  });

  // Download a blob by its content hash, through the cache. First hit for a
  // hash is a MISS served from disk; later hits are HITs served from memory.
  app.get('/blobs/:hash', async (req, res) => {
    const { hash } = req.params;
    if (!blobStore.has(hash)) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    const { data, status } = await cdn.fetch(hash);
    const owner = metadata
      .listFiles()
      .find((f) => f.hash === hash);
    res.setHeader('X-Cache', status);
    res.setHeader(
      'Content-Type',
      owner?.content_type ?? 'application/octet-stream',
    );
    res.send(data);
  });

  // Delete one metadata entry. The blob only leaves disk once no other entry
  // references it — that's the reference count doing its job.
  app.delete('/files/:id', async (req, res) => {
    const record = metadata.getFile(Number(req.params.id));
    if (!record) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    metadata.removeFile(record.id);
    if (metadata.refCount(record.hash) === 0) {
      await blobStore.delete(record.hash);
      cdn.invalidate(record.hash);
    }
    res.status(204).end();
  });

  sessions.startSweeper();

  return {
    express: app,
    blobStore,
    metadata,
    cdn,
    sessions,
    close: () => {
      sessions.stopSweeper();
      metadata.close();
    },
  };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const dataDir = process.env.DATA_DIR ?? path.join(process.cwd(), 'data');
  const port = Number(process.env.PORT ?? 3000);
  createApp({ dataDir }).then((app) => {
    app.express.listen(port, () => {
      console.log(`minis3 listening on http://localhost:${port}`);
    });
  });
}
