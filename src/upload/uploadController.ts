// HTTP upload orchestration.
// This router coordinates raw request bytes, chunk sessions, blob writes, and
// metadata commits. It contains API behavior but leaves persistence details to
// the injected storage and metadata classes.
import { Router } from 'express';
import type { Request } from 'express';

import type { BlobStore } from '../storage/blobStore.js';
import type { MetadataDb } from '../metadata/metadataDb.js';
import type { ChunkSessionManager } from './chunkSession.js';

export interface UploadDeps {
  blobStore: BlobStore;
  metadata: MetadataDb;
  sessions: ChunkSessionManager;
}

function filenameOf(req: Request, fallback: string): string {
  const header = req.header('x-filename');
  return header && header.trim() ? header.trim() : fallback;
}

function contentTypeOf(req: Request): string {
  return req.header('content-type') || 'application/octet-stream';
}

// Handles both the one-shot upload and the chunked upload flow. Either way the
// full content is hashed once and only then committed to the blob store, so the
// storage key is always content-derived, never the client's filename.
export function createUploadRouter(deps: UploadDeps): Router {
  const router = Router();
  const { blobStore, metadata, sessions } = deps;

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

  // Open a chunked upload session.
  router.post('/uploads', async (req, res) => {
    const { filename, contentType } = (req.body ?? {}) as {
      filename?: string;
      contentType?: string;
    };
    const session = await sessions.create(
      filename?.trim() || 'upload.bin',
      contentType || 'application/octet-stream',
    );
    res.status(201).json({ id: session.id });
  });

  // Upload a single chunk at a given index.
  router.put('/uploads/:id/chunks/:index', async (req, res) => {
    if (!sessions.get(req.params.id)) {
      res.status(404).json({ error: 'unknown upload session' });
      return;
    }
    const index = Number(req.params.index);
    if (!Number.isInteger(index) || index < 0) {
      res.status(400).json({ error: 'invalid chunk index' });
      return;
    }
    const body = req.body as Buffer;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: 'empty chunk' });
      return;
    }
    await sessions.saveChunk(req.params.id, index, body);
    res.status(204).end();
  });

  // Finish a chunked upload: reassemble, hash, commit, record metadata.
  router.post('/uploads/:id/complete', async (req, res) => {
    const session = sessions.get(req.params.id);
    if (!session) {
      res.status(404).json({ error: 'unknown upload session' });
      return;
    }
    let content: Buffer;
    try {
      content = await sessions.assemble(session.id);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }
    const hash = await blobStore.write(content);
    const record = metadata.addFile({
      filename: session.filename,
      hash,
      size: content.length,
      content_type: session.content_type,
    });
    await sessions.discard(session.id);
    res.status(201).json(record);
  });

  // Abandon a session and clean up its temp chunks.
  router.delete('/uploads/:id', async (req, res) => {
    await sessions.discard(req.params.id);
    res.status(204).end();
  });

  return router;
}
