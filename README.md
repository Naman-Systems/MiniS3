<div align="center">

# 🪣 MiniS3

**Content-addressable blob storage with chunked uploads, deduplication and a CDN-style cache.**

![Node.js](https://img.shields.io/badge/Node.js-20-339933?logo=nodedotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![Express](https://img.shields.io/badge/Express-HTTP-000000?logo=express&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-metadata-003B57?logo=sqlite&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-19%20passing-6E9F18?logo=vitest&logoColor=white)

[Features](#-features) • [Quick start](#-quick-start) • [Architecture](#-architecture) • [API](#-api) • [Tests](#-tests)

</div>

---

## 📖 Overview

MiniS3 stores files on local disk under the **hash of their content**, not their name. Metadata lives in SQLite, and downloads pass through an in-memory LRU cache that behaves like a CDN in front of storage.

It is portfolio-scale on purpose. It's built to show the interesting trade-offs (deduplication, reference counting, cache hits and misses), not to reimplement S3.

## ✨ Features

| | Feature | What it does |
|---|---|---|
| 🔑 | **Content-addressable storage** | The storage key is `sha256(content)` |
| 🧬 | **Deduplication** | Identical bytes are stored once, under any number of names |
| 🔢 | **Reference counting** | A blob is removed only when its last metadata row is deleted |
| 🧩 | **Chunked uploads** | Chunks arrive in any order and are reassembled by index |
| 🧹 | **Session cleanup** | Abandoned upload sessions are swept after a TTL |
| ⚡ | **Read-through LRU cache** | `X-Cache: MISS` on first download, `HIT` on repeats |

## 🚀 Quick start

**Prerequisite:** Node.js 20

```bash
npm install
npm start            # http://localhost:3000
```

**See deduplication:** same content, two names, one blob.

```bash
curl -X POST localhost:3000/files -H 'x-filename: a.txt' --data 'hello'
curl -X POST localhost:3000/files -H 'x-filename: b.txt' --data 'hello'
curl localhost:3000/files
```

**See the cache:** the header flips from `MISS` to `HIT`.

```bash
HASH=$(curl -s localhost:3000/files | grep -o '"hash":"[a-f0-9]*"' | head -1 | cut -d'"' -f4)
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # MISS
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # HIT
```

📘 Full install, configuration and demo walkthrough: [`setup.md`](./setup.md)

## 🏗 Architecture

```mermaid
flowchart TD
    C([Client]) --> S[Express server]
    S -->|uploads| U["upload/<br/>chunkSession · uploadController"]
    S -->|file records| M[("metadata/<br/>SQLite")]
    S -->|downloads| L["cdn/<br/>LRU cache"]
    U --> B["storage/<br/>blobStore"]
    L -->|on MISS| B
    B --> D[("data/blobs/xx/rest-of-hash")]
```

| Module | Responsibility |
|---|---|
| `storage/blobStore.ts` | Bytes on disk, sharded by the first 2 hash characters. Knows nothing about filenames. |
| `metadata/metadataDb.ts` | One `files` table. Knows blobs only by hash. |
| `cdn/cacheLayer.ts` | Read-through LRU. Without it, downloads still work from disk. |
| `upload/chunkSession.ts` | Temp directories for in-progress uploads, swept on a TTL. |
| `server.ts` | Wiring only. |

## 🧬 How deduplication works

```mermaid
flowchart LR
    A["report-final.txt"] --> H{{sha256}}
    B["report-copy.txt<br/>(same bytes)"] --> H
    H --> O[("1 blob on disk")]
    H --> R["2 rows in files table"]
```

The reference count is simply the number of rows pointing at a hash (`SELECT COUNT(*) ... WHERE hash = ?`), so there is no separate counter to drift out of sync.

## 📤 Upload flows

**One shot:** the request body is the whole file.

```
POST /files    body: <bytes>    headers: x-filename, content-type
  → hash the body, write the blob if new, insert a metadata row
```

**Chunked:** for large files.

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    C->>S: POST /uploads
    S-->>C: { id }
    loop each chunk, any order
        C->>S: PUT /uploads/:id/chunks/:index
    end
    C->>S: POST /uploads/:id/complete
    S->>S: reassemble, hash, commit
    S-->>C: metadata
```

Nothing reaches the blob store until `complete`. An upload with a gap in its chunk indexes is rejected.

## ⚡ Caching

```
GET /blobs/<hash>   first time   → X-Cache: MISS   read from disk, then cache
GET /blobs/<hash>   again        → X-Cache: HIT    served from memory
```

The cache holds a fixed number of entries and evicts the least recently used. Deleting the last reference to a blob removes it from disk and invalidates its cache entry.

## 🔌 API

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/files` | One-shot upload (raw body) |
| `GET` | `/files` | List metadata |
| `GET` | `/files/:id` | Get one metadata record |
| `DELETE` | `/files/:id` | Delete a record (and the blob if last) |
| `GET` | `/blobs/:hash` | Download through the cache |
| `POST` | `/uploads` | Open an upload session |
| `PUT` | `/uploads/:id/chunks/:index` | Upload one chunk |
| `POST` | `/uploads/:id/complete` | Reassemble, hash, commit |
| `DELETE` | `/uploads/:id` | Abandon a session |
| `GET` | `/health` | Liveness check |

## 🧪 Tests

```bash
npm test
```

The 19 tests cover:

- ✅ Identical content gives one blob and two metadata rows
- ✅ A chunked upload hashes the same as the whole file
- ✅ Abandoned sessions are cleaned up
- ✅ Downloads report `MISS`, then `HIT`
- ✅ A shared blob survives until its last reference is deleted

## 📁 Project layout

```
src/
├── storage/     blobStore.ts · hash.ts
├── metadata/    metadataDb.ts
├── upload/      chunkSession.ts · uploadController.ts
├── cdn/         cacheLayer.ts
└── server.ts
tests/
```

## 🛠 Stack

**TypeScript** on **Node 20** · **Express** for HTTP · **better-sqlite3** for metadata · raw **fs** for blobs · **Vitest** for tests

Runtime dependencies are just `express` and `better-sqlite3`, with zero vulnerabilities reported by `npm audit`.