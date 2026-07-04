import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import express from 'express';
import type { Express } from 'express';

import { MetadataDb } from './metadata/metadataDb.js';
import { BlobStore } from './storage/blobStore.js';
import { createUploadRouter } from './upload/uploadController.js';

export interface AppConfig {
  dataDir: string;
}

export interface App {
  express: Express;
  blobStore: BlobStore;
  metadata: MetadataDb;
  close: () => void;
}

export async function createApp(config: AppConfig): Promise<App> {
  const blobsDir = path.join(config.dataDir, 'blobs');
  await fs.mkdir(blobsDir, { recursive: true });

  const blobStore = new BlobStore(blobsDir);
  const metadata = new MetadataDb(path.join(config.dataDir, 'metadata.db'));

  const app = express();
  const raw = express.raw({ type: () => true, limit: '1gb' });

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.use(raw, createUploadRouter({ blobStore, metadata }));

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

  // Download a blob by its content hash, straight from disk for now.
  app.get('/blobs/:hash', async (req, res) => {
    const { hash } = req.params;
    if (!blobStore.has(hash)) {
      res.status(404).json({ error: 'not found' });
      return;
    }
    const owner = metadata.listFiles().find((f) => f.hash === hash);
    res.setHeader(
      'Content-Type',
      owner?.content_type ?? 'application/octet-stream',
    );
    res.send(await blobStore.read(hash));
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
    }
    res.status(204).end();
  });

  return {
    express: app,
    blobStore,
    metadata,
    close: () => {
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
