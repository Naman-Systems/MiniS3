// SQLite metadata repository.
// This module maps logical file records to content hashes. It deliberately does
// not read or write blob bytes; blob lifecycle is counted through hash references.
import Database from 'better-sqlite3';

export interface FileRecord {
  id: number;
  filename: string;
  hash: string;
  size: number;
  content_type: string;
  created_at: string;
}

export interface NewFile {
  filename: string;
  hash: string;
  size: number;
  content_type: string;
}

// Metadata knows about blobs only by their hash. It never touches blob bytes.
// A blob's reference count is just how many file rows point at that hash, so
// we don't need a separate column to keep in sync — COUNT(*) is the truth.
export class MetadataDb {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        filename TEXT NOT NULL,
        hash TEXT NOT NULL,
        size INTEGER NOT NULL,
        content_type TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_files_hash ON files(hash);
    `);
  }

  addFile(input: NewFile): FileRecord {
    const info = this.db
      .prepare(
        `INSERT INTO files (filename, hash, size, content_type)
         VALUES (@filename, @hash, @size, @content_type)`,
      )
      .run(input);
    return this.getFile(Number(info.lastInsertRowid))!;
  }

  getFile(id: number): FileRecord | undefined {
    return this.db.prepare('SELECT * FROM files WHERE id = ?').get(id) as
      | FileRecord
      | undefined;
  }

  listFiles(): FileRecord[] {
    return this.db
      .prepare('SELECT * FROM files ORDER BY id DESC')
      .all() as FileRecord[];
  }

  refCount(hash: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM files WHERE hash = ?')
      .get(hash) as { n: number };
    return row.n;
  }

  removeFile(id: number): boolean {
    const info = this.db.prepare('DELETE FROM files WHERE id = ?').run(id);
    return info.changes > 0;
  }

  close(): void {
    this.db.close();
  }
}
