# Setup

Everything needed to get MiniS3 running from a fresh clone. Target: clone → API
up → upload/download demo working in under five minutes.

## Requirements

| Tool    | Version        | Notes                                         |
|---------|----------------|-----------------------------------------------|
| Node.js | 20 LTS or newer| `better-sqlite3` ships prebuilt binaries for it |
| npm     | 10 or newer    | comes with Node                               |

No database server, no cloud account, no Docker. Metadata lives in a local
SQLite file and blobs live on the local disk.

Check what you have:

```bash
node -v   # v20.x or higher
npm -v    # 10.x or higher
```

## Install

```bash
git clone git@github.com:NamanBharsakale/MiniS3.git
cd MiniS3
npm install
```

`npm install` compiles `better-sqlite3`. It uses a prebuilt binary on common
platforms; if it has to build from source instead, you'll need the usual native
build toolchain (`build-essential` / Xcode command line tools / MSVC).

## Run

```bash
npm start
# minis3 listening on http://localhost:3000
```

On first start it creates a `data/` directory:

```
data/
├── blobs/         # content-addressable blob files, sharded by hash
├── tmp/           # in-progress chunked upload sessions
└── metadata.db    # SQLite metadata
```

`data/` is gitignored — it's local state, safe to delete to reset the service.

### Configuration

Both are optional environment variables:

| Variable   | Default          | Purpose                        |
|------------|------------------|--------------------------------|
| `PORT`     | `3000`           | HTTP port                      |
| `DATA_DIR` | `./data`         | where blobs, temp files and the DB live |

```bash
PORT=8080 DATA_DIR=/var/lib/minis3 npm start
```

## Smoke test the running service

```bash
# upload the same content under two names — dedup gives one blob, two rows
curl -X POST localhost:3000/files -H 'x-filename: a.txt' --data 'hello minis3'
curl -X POST localhost:3000/files -H 'x-filename: b.txt' --data 'hello minis3'
curl localhost:3000/files

# grab the hash and download twice — the cache header flips MISS -> HIT
HASH=$(curl -s localhost:3000/files | grep -o '"hash":"[a-f0-9]*"' | head -1 | cut -d'"' -f4)
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # MISS
curl -sD - -o /dev/null localhost:3000/blobs/$HASH | grep -i x-cache   # HIT

# confirm dedup on disk: exactly one blob file
find data/blobs -type f
```

## Chunked upload demo

```bash
# open a session
ID=$(curl -s -X POST localhost:3000/uploads \
  -H 'content-type: application/json' \
  -d '{"filename":"big.txt","contentType":"text/plain"}' | grep -o '"id":"[^"]*"' | cut -d'"' -f4)

# upload two chunks
curl -X PUT "localhost:3000/uploads/$ID/chunks/0" --data 'first-half-'
curl -X PUT "localhost:3000/uploads/$ID/chunks/1" --data 'second-half'

# commit: chunks are reassembled, hashed once, stored as one blob
curl -X POST "localhost:3000/uploads/$ID/complete"
```

## Tests

```bash
npm test            # run once
npm run test:watch  # watch mode
```

19 tests cover the behaviours that matter: content dedup on disk, chunked
reassembly matching the whole-file hash, abandoned-session cleanup, cache
miss-then-hit, and reference-counted deletion.

## Scripts

| Command              | What it does                                 |
|----------------------|----------------------------------------------|
| `npm start`          | run the server (`tsx src/server.ts`)         |
| `npm run dev`        | run with auto-reload on file changes         |
| `npm run build`      | type-check and emit JS to `dist/`            |
| `npm test`           | run the test suite once                      |
| `npm run test:watch` | run tests in watch mode                      |

## Deploying

MiniS3 is a single Node process with local disk state. To run it as a
deployable v1:

1. Provision a host with Node 20+.
2. Point `DATA_DIR` at a persistent volume — blobs and the SQLite file must
   survive restarts.
3. `npm ci` then `npm start` (or `npm run build` and run `dist/server.js` with
   plain `node`).
4. Put it behind a reverse proxy if you need TLS.

There is no external service to configure — no vulnerabilities in the production
dependency tree (`npm audit --omit=dev` reports zero), and the only runtime deps
are `express` and `better-sqlite3`.
