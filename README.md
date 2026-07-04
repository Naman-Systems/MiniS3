# MiniS3

A small **content-addressable blob storage** service — upload files in one shot
or in chunks, store them on disk keyed by the hash of their content (not their
name), track metadata in SQLite, and serve downloads through an in-memory LRU
cache that behaves like a CDN in front of storage.

Portfolio-scale on purpose: local disk, SQLite, an in-process cache. It's built
to show the interesting tradeoffs — deduplication, reference counting, cache
hit/miss — not to reimplement S3.

- **Runtime deps:** `express`, `better-sqlite3` — and `npm audit` reports **zero
  vulnerabilities**.
- **Tests:** 19 passing (Vitest), strict TypeScript.
- **Setup:** fresh clone to a working demo in under 5 minutes — see
  [`setup.md`](./setup.md).

## Features

- **Content-addressable storage** — the storage key is `sha256(content)`.
  Identical bytes are stored once no matter how many times, or under how many
  names, they're uploaded.
- **Automatic deduplication** — two files with the same content share one blob on
  disk and two metadata rows.
- **Reference counting** — a blob is removed from disk only when the last
  metadata row referencing it is deleted.
- **Chunked uploads** — large files upload piece by piece; the server reassembles
  in order, hashes once, and commits a single blob. Chunks can arrive in any
  order.
- **Abandoned-session cleanup** — a dropped upload never leaves orphaned data;
  stale sessions are swept on a TTL.
- **CDN-style cache** — downloads go through a read-through LRU. First request
  for a hash is a `MISS` from disk, repeats are a `HIT` from memory, visible via
  the `X-Cache` header.

## Quick start

```bash
npm install
npm start            # http://localhost:3000

# same content, two names -> one blob on disk, two metadata rows
curl -X POST localhost:3000/files -H 'x-filename: a.txt' --data 'hello'
curl -X POST localhost:3000/files -H 'x-filename: b.txt' --data 'hello'
curl localhost:3000/files

# download twice, watch the cache header flip MISS -> HIT
HASH=$(curl -s localhost:3000/files | grep -o '"hash":"[a-f0-9]*"' | head -1 | cut -d'"' -f4)
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # MISS
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # HIT
```

Full install, configuration, and demo walkthrough: [`setup.md`](./setup.md).

## Why content-addressable?

The storage key for a blob is `sha256(content)`, never the filename. Two
different files with identical bytes hash to the same key, so they share one blob
on disk. The metadata table records the two filenames separately, both pointing
at that one hash. That's automatic deduplication, and it's the whole point.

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

Each module has one job and stays out of the others' business:

- `storage/blobStore.ts` — bytes on disk, sharded `blobs/<2 chars>/<rest>`. Knows
  nothing about filenames or the database.
- `metadata/metadataDb.ts` — SQLite, one `files` table. Knows blobs only by hash;
  never reads blob bytes.
- `cdn/cacheLayer.ts` — read-through LRU in front of blob reads. Delete this
  module and downloads still work — they just hit disk every time.
- `upload/chunkSession.ts` — temp directories for in-progress chunked uploads,
  swept on a TTL.
- `server.ts` — wiring only.

## Upload flows

**One shot** — the request body is the whole file:

```
POST /files            body: <bytes>,  headers: x-filename, content-type
  → hash the body, write blob if new, insert a metadata row
```

**Chunked** — for large files, uploaded piece by piece:

```
POST /uploads                       → { id }          open a session
PUT  /uploads/:id/chunks/:index     body: <chunk>     store chunk N (any order)
POST /uploads/:id/complete          → metadata        reassemble 0..n, hash, commit
```

Chunks land in a per-session temp directory; nothing touches the blob store until
`complete`. Reassembly is strictly by index, so an incomplete upload (a missing
chunk) is rejected instead of committing a corrupt blob. Sessions abandoned past
the TTL are swept along with their temp files.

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

| Method | Path                          | Purpose                               |
|--------|-------------------------------|---------------------------------------|
| POST   | `/files`                      | one-shot upload (raw body)            |
| GET    | `/files`                      | list metadata                         |
| GET    | `/files/:id`                  | one metadata record                   |
| DELETE | `/files/:id`                  | delete a metadata row (+ blob if last)|
| GET    | `/blobs/:hash`                | download a blob through the cache     |
| POST   | `/uploads`                    | open a chunked upload session         |
| PUT    | `/uploads/:id/chunks/:index`  | upload one chunk                      |
| POST   | `/uploads/:id/complete`       | reassemble, hash, commit              |
| DELETE | `/uploads/:id`                | abandon a session                     |
| GET    | `/health`                     | liveness check                        |

## Tests

```bash
npm test
```

Covers the things that actually matter: identical content produces one blob on
disk but two metadata rows, a chunked upload reassembles to the same hash as the
whole file, an abandoned session gets cleaned up, downloads report MISS then HIT,
and a shared blob survives until its last reference is deleted.

## Project layout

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

TypeScript on Node 20, Express for the HTTP layer, `better-sqlite3` for metadata,
raw `fs` for blobs, Vitest for tests.
