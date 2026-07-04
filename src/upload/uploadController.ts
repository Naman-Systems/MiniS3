import { Router } from 'express';
import type { Request } from 'express';

import type { BlobStore } from '../storage/blobStore.js';
import type { MetadataDb } from '../metadata/metadataDb.js';

export interface UploadDeps {
  blobStore: BlobStore;
  metadata: MetadataDb;
}

function filenameOf(req: Request, fallback: string): string {
  const header = req.header('x-filename');
  return header && header.trim() ? header.trim() : fallback;
}

function contentTypeOf(req: Request): string {
  return req.header('content-type') || 'application/octet-stream';
}

// The whole file is hashed once and committed to the blob store, so the storage
// key is always content-derived, never the client's filename.
export function createUploadRouter(deps: UploadDeps): Router {
  const router = Router();
  const { blobStore, metadata } = deps;

  // One-shot upload: raw body is the whole file.
  router.post('/files', async (req, res) => {
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: 'empty body' });
      return;
    }
    const hash = await blobStore.write(body);
    const record = metadata.addFile({
      filename: filenameOf(req, 'upload.bin'),
      hash,
      size: body.length,
      content_type: contentTypeOf(req),
    });
    res.status(201).json(record);
  });

  return router;
}
