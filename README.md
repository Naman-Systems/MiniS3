# MiniS3

A small content-addressable blob storage service. You upload files (in one
shot or in chunks), they're stored on disk keyed by the hash of their content
rather than their name, a SQLite database tracks the metadata, and downloads go
through an in-memory LRU cache that behaves like a CDN sitting in front of
storage.

It's a portfolio-scale project — local disk, SQLite, an in-process cache — built
to show the interesting tradeoffs (dedup, reference counting, cache hit/miss)
rather than to reimplement S3.

## Why content-addressable?

The storage key for a blob is `sha256(content)`, never the filename. Two
different files with identical bytes hash to the same key, so they share one
blob on disk. The metadata table records the two filenames separately, both
pointing at that one hash. That's automatic deduplication, and it's the whole
point.

```
  upload "report-final.txt"  ┐
  ("the same bytes")         │        ┌─────────────────────────┐
                             ├──hash──▶│  blobs/18/e31db9...eed1  │  one blob
  upload "report-copy.txt"   │        └─────────────────────────┘
  ("the same bytes")         ┘
                                       ┌─────────────────────────┐
                                       │  files table (SQLite)   │
                                       │  1  report-final.txt ─┐ │  two rows,
                                       │  2  report-copy.txt  ─┼─┼──▶ same hash
                                       └───────────────────────┴─┘
```

## Architecture

```
   client
     │  POST /files                GET /blobs/:hash
     ▼                                   │
┌─────────────────────────────────────────────────────┐
│                    Express server                    │
│                                                      │
│  upload/            metadata/          cdn/          │
│  ┌───────────────┐  ┌──────────────┐   ┌───────────┐ │
│  │ chunkSession  │  │ metadataDb   │   │ CdnCache  │ │
│  │ uploadCtrl    │  │ (SQLite)     │   │ (LRU)     │ │
│  └──────┬────────┘  └──────────────┘   └─────┬─────┘ │
│         │  reassemble + hash                 │ read  │
│         ▼                                     ▼       │
│                    storage/ blobStore                │
│              content-addressable files on disk       │
└─────────────────────────────────────────────────────┘
                          │
                          ▼
              data/blobs/<2 chars>/<rest of hash>
```

The cache is a plain read-through wrapper in front of `blobStore`. It only knows
about hashes and bytes — delete `cdn/` and downloads still work, they just hit
disk every time.

## Upload flows

**One shot** — the request body is the whole file:

```
POST /files            body: <bytes>
                       headers: x-filename, content-type
  → hash the body, write blob if new, insert a metadata row
```

**Chunked** — for large files, uploaded piece by piece:

```
POST /uploads                       → { id }          open a session
PUT  /uploads/:id/chunks/:index     body: <chunk>     store chunk N
PUT  /uploads/:id/chunks/:index     ...               (any order)
POST /uploads/:id/complete          → metadata        reassemble 0..n,
                                                       hash once, commit
```

Chunks land in a per-session temp directory and nothing touches the blob store
until `complete`. Reassembly is strictly by index, so an incomplete upload (a
missing chunk) is rejected instead of committing a corrupt blob. Sessions
abandoned past a TTL are swept away along with their temp files, so a dropped
upload never leaves orphaned data behind.

## Cache hit/miss

```
GET /blobs/<hash>   (first time)   → X-Cache: MISS   read from disk, cache it
GET /blobs/<hash>   (again)        → X-Cache: HIT    served from memory
```

The cache is an LRU with a fixed entry cap; the least-recently-used blob is
evicted when it's full. Deleting the last metadata row for a hash removes the
blob from disk and invalidates its cache entry.

## Reference counting

A blob's reference count is just how many metadata rows point at its hash —
`SELECT COUNT(*) ... WHERE hash = ?`, no separate counter to drift out of sync.
Deleting one filename decrements it implicitly; the blob is only removed from
disk once the count hits zero.

## API

| Method | Path                          | Purpose                              |
|--------|-------------------------------|--------------------------------------|
| POST   | `/files`                      | one-shot upload (raw body)           |
| GET    | `/files`                      | list metadata                        |
| GET    | `/files/:id`                  | one metadata record                  |
| DELETE | `/files/:id`                  | delete a metadata row (+ blob if last)|
| GET    | `/blobs/:hash`                | download a blob through the cache    |
| POST   | `/uploads`                    | open a chunked upload session        |
| PUT    | `/uploads/:id/chunks/:index`  | upload one chunk                     |
| POST   | `/uploads/:id/complete`       | reassemble, hash, commit             |
| DELETE | `/uploads/:id`                | abandon a session                    |

## Running it

```bash
npm install
npm start            # listens on http://localhost:3000

# upload the same content under two names — one blob, two rows
curl -X POST localhost:3000/files -H 'x-filename: a.txt' --data 'hello'
curl -X POST localhost:3000/files -H 'x-filename: b.txt' --data 'hello'
curl localhost:3000/files

# download twice and watch the cache header flip
HASH=$(curl -s localhost:3000/files | grep -o '"hash":"[a-f0-9]*"' | head -1 | cut -d'"' -f4)
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # MISS
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # HIT
```

`DATA_DIR` (default `./data`) and `PORT` (default `3000`) are configurable via
env vars.

## Tests

```bash
npm test
```

Covers the things that actually matter: identical content produces one blob on
disk but two metadata rows, a chunked upload reassembles to the same hash as the
whole file, an abandoned session gets cleaned up, downloads report MISS then HIT,
and a shared blob survives until its last reference is deleted.

## Layout

```
src/
  storage/   blobStore.ts   content-addressable read/write on disk
             hash.ts        sha256 helper
  metadata/  metadataDb.ts  SQLite, one files table
  upload/    chunkSession.ts   in-progress chunked uploads
             uploadController.ts
  cdn/       cacheLayer.ts  LRU + read-through CdnCache
  server.ts  wires it all together
tests/
```

## Stack

TypeScript on Node, Express for the HTTP layer, `better-sqlite3` for metadata,
raw `fs` for blobs, Vitest for tests.
