// Metadata database contract tests.
// These tests exercise SQLite record lifecycle and hash reference counting without
// creating or reading actual blob files.
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { MetadataDb } from '../src/metadata/metadataDb.js';

let dir: string;
let db: MetadataDb;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), 'minis3-meta-'));
  db = new MetadataDb(path.join(dir, 'metadata.db'));
});

afterEach(async () => {
  db.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe('MetadataDb', () => {
  it('stores and reads back a file record', () => {
    const record = db.addFile({
      filename: 'notes.txt',
      hash: 'abc123',
      size: 42,
      content_type: 'text/plain',
    });

    expect(record.id).toBeGreaterThan(0);
    expect(db.getFile(record.id)).toMatchObject({
      filename: 'notes.txt',
      hash: 'abc123',
      size: 42,
      content_type: 'text/plain',
    });
  });

  it('counts references as the number of rows sharing a hash', () => {
    db.addFile({ filename: 'a.txt', hash: 'shared', size: 1, content_type: 'text/plain' });
    db.addFile({ filename: 'b.txt', hash: 'shared', size: 1, content_type: 'text/plain' });

    expect(db.refCount('shared')).toBe(2);
  });

  it('drops the reference count when a row is removed', () => {
    const a = db.addFile({ filename: 'a.txt', hash: 'h', size: 1, content_type: 'text/plain' });
    db.addFile({ filename: 'b.txt', hash: 'h', size: 1, content_type: 'text/plain' });

    db.removeFile(a.id);

    expect(db.refCount('h')).toBe(1);
    expect(db.getFile(a.id)).toBeUndefined();
  });

  it('lists files newest first', () => {
    db.addFile({ filename: 'old.txt', hash: 'h1', size: 1, content_type: 'text/plain' });
    const newer = db.addFile({ filename: 'new.txt', hash: 'h2', size: 1, content_type: 'text/plain' });

    expect(db.listFiles()[0].id).toBe(newer.id);
  });
});
