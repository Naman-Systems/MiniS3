// Temporary chunked-upload session manager.
// Chunks remain isolated in disk temp folders until completion; assembly is
// performed by chunk index, never by upload arrival order.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface UploadSession {
  id: string;
  filename: string;
  content_type: string;
  dir: string;
  createdAt: number;
  chunks: Set<number>;
}

const DEFAULT_TTL_MS = 10 * 60 * 1000;

// Tracks in-progress chunked uploads. Each session gets its own temp directory
// where chunks land as separate files named by index. Nothing is committed to
// the blob store until the client says the upload is complete.
export class ChunkSessionManager {
  private readonly sessions = new Map<string, UploadSession>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly tmpRoot: string,
    private readonly ttlMs: number = DEFAULT_TTL_MS,
  ) {}

  async create(filename: string, contentType: string): Promise<UploadSession> {
    const id = randomUUID();
    const dir = path.join(this.tmpRoot, id);
    await fs.mkdir(dir, { recursive: true });
    const session: UploadSession = {
      id,
      filename,
      content_type: contentType,
      dir,
      createdAt: Date.now(),
      chunks: new Set(),
    };
    this.sessions.set(id, session);
    return session;
  }

  get(id: string): UploadSession | undefined {
    return this.sessions.get(id);
  }

  async saveChunk(id: string, index: number, data: Buffer): Promise<void> {
    const session = this.require(id);
    await fs.writeFile(path.join(session.dir, String(index)), data);
    session.chunks.add(index);
  }

  // Reassembles chunks strictly in index order, 0..n-1. A gap means the client
  // never finished uploading, so we refuse rather than commit a corrupt blob.
  async assemble(id: string): Promise<Buffer> {
    const session = this.require(id);
    const indices = [...session.chunks].sort((a, b) => a - b);
    if (indices.length === 0) {
      throw new Error(`upload ${id} has no chunks`);
    }
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] !== i) {
        throw new Error(`missing chunk ${i} for upload ${id}`);
      }
    }
    const parts: Buffer[] = [];
    for (const index of indices) {
      parts.push(await fs.readFile(path.join(session.dir, String(index))));
    }
    return Buffer.concat(parts);
  }

  async discard(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    if (existsSync(session.dir)) {
      await fs.rm(session.dir, { recursive: true, force: true });
    }
  }

  // Removes sessions that have been sitting around past the TTL so an abandoned
  // upload never leaves a temp directory orphaned forever.
  async cleanupExpired(now: number = Date.now()): Promise<number> {
    let removed = 0;
    for (const session of [...this.sessions.values()]) {
      if (now - session.createdAt > this.ttlMs) {
        await this.discard(session.id);
        removed++;
      }
    }
    return removed;
  }

  startSweeper(intervalMs: number = 60 * 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.cleanupExpired();
    }, intervalMs);
    this.timer.unref?.();
  }

  stopSweeper(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private require(id: string): UploadSession {
    const session = this.sessions.get(id);
    if (!session) throw new Error(`unknown upload session ${id}`);
    return session;
  }
}
