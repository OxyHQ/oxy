##
## Dockerfile for the Oxy API Server
##
## Runs the Express API. Inbound email is handled by Cloudflare Email
## Routing -> Worker -> /email/inbound in production. Do not expose public
## SMTP ports from this API container.
##
## Build:  docker build -t oxy-api .
## Run:    docker run --env-file .env -p 8080:8080 oxy-api
##

FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b AS bun-bin

FROM node:24-alpine AS bun-node

# Copy one platform-specific, digest-pinned Bun binary. Installing the npm
# wrapper retained multiple @oven platform binaries and added 346 MiB to the
# runtime while only one 85 MiB executable can ever run in a given image.
COPY --from=bun-bin /usr/local/bin/bun /usr/local/bin/bun
# The stages below check this Bun against package.json `packageManager`, oxy's
# one Bun pin, once the manifests are in (bun-version-check). Moving Bun is that
# pin plus the two `oven/bun` tags and digests in this file.

FROM alpine:3.22 AS workspace-manifests

WORKDIR /app

# Frozen installs need the complete workspace graph that produced bun.lock.
# Keep every manifest while discarding unrelated source before the install
# stages, so dependency resolution is reproducible without building the apps.
COPY package.json bun.lock ./
COPY patches/ patches/
COPY vendor/expo-native/oxy.so-expo-cli-native-58.1.19+oxy.native.1.tgz vendor/expo-native/oxy.so-expo-code-signing-native-0.1.2.tgz ./vendor/expo-native/
COPY packages/ packages/
RUN find packages -type f ! -name package.json -delete

FROM bun-node AS builder

WORKDIR /app

# Validate the committed lock against the complete manifest graph, while only
# materializing the API workspace and its transitive workspace dependencies.
COPY --from=workspace-manifests /app/ ./
# bun-version-check
RUN bun -e 'const pin = require("./package.json").packageManager; if (pin !== `bun@${Bun.version}`) { console.error(`image Bun ${Bun.version} is not package.json packageManager ${pin}`); process.exit(1); }' \
    && bun install --frozen-lockfile --filter @oxy.so/api

# Permanent removal: every materialized package is scanned before any build or
# publish. A cached/unreachable Forge copy is still forbidden.
RUN node -e 'const fs=require("node:fs"),path=require("node:path"); function scan(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,e.name); if(e.name==="node-forge" || e.name.startsWith("node-forge@"))throw Error("Retained Forge path: "+file); if(e.isDirectory())scan(file); else if(e.isFile() && e.name==="package.json" && JSON.parse(fs.readFileSync(file,"utf8")).name==="node-forge")throw Error("Retained Forge package: "+file);}} scan("node_modules"); console.log("Installed Forge copies: 0");'

# The install above is UNLOCKED, so this asserts the one property the lockfile
# would otherwise have guaranteed: that the express types resolve to exactly one
# copy. Several `@types/*` packages for express middleware (`@types/multer`,
# `@types/compression`, `@types/swagger-ui-express`) request `@types/express: "*"`,
# which resolves to `latest` and can land BESIDE the v5 the runtime actually
# uses; tsc then sees two express type identities and fails 200 lines later in
# `routes/assets.ts`, `routes/email.ts` and `server.ts` — files nobody touched —
# which reads like an application bug and is not one. The root `overrides` entry
# is what holds it to one copy; this fails the build AT the cause if that entry
# is ever dropped or defeated.
RUN set -eu; \
    found=$(ls -d node_modules/.bun/@types+express@* 2>/dev/null | wc -l); \
    if [ "$found" -ne 1 ]; then \
      echo "FATAL: expected exactly 1 @types/express resolution in the image, found ${found}:" >&2; \
      ls -d node_modules/.bun/@types+express@* 2>/dev/null >&2 || true; \
      echo "The root package.json 'overrides' entry pinning @types/express to the catalog range is missing or defeated." >&2; \
      exit 1; \
    fi; \
    echo "express types: exactly one resolution ($(ls -d node_modules/.bun/@types+express@*))"

# Copy source code
COPY packages/core/ packages/core/
COPY packages/telemetry/ packages/telemetry/
COPY packages/mcp/ packages/mcp/
COPY packages/protocol/ packages/protocol/
COPY packages/contracts/ packages/contracts/
COPY packages/federation/ packages/federation/
COPY packages/db/ packages/db/
COPY packages/utils/ packages/utils/
COPY packages/api/ packages/api/

# drizzle-orm's runtime migrator reads the SQL files and meta/_journal.json.
# The 46 historical drizzle-kit snapshots are generation inputs only and added
# roughly 25 MiB to every API task, so stage the exact runtime ledger here.
RUN mkdir -p packages/api/drizzle-runtime/meta \
    && cp packages/api/drizzle/*.sql packages/api/drizzle-runtime/ \
    && cp packages/api/drizzle/meta/_journal.json packages/api/drizzle-runtime/meta/

# Build contracts first (api depends on it at runtime via dist/cjs), then
# protocol (the signed-record crypto base core + api consume), then federation
# (HTTP signatures for outbound ActivityPub fetches), then core (api imports
# @oxy.so/core/server — safeFetch etc.), then db (every entry point in
# @oxy.so/db resolves into dist/, which is gitignored and produced by no install
# hook), then utils (same shape — `@oxy.so/utils/sql` is types-and-all inside
# dist/, and packages/api imports it), then api.
RUN bun run --filter @oxy.so/contracts build
RUN bun run --filter @oxy.so/protocol build
RUN bun run --filter @oxy.so/telemetry build
RUN bun run --filter @oxy.so/core build
RUN bun run --filter @oxy.so/mcp build
# Federation's public build script rebuilds contracts, protocol and core before
# compiling itself. Those exact artifacts were produced above, so invoke only
# Federation's three package-local compilation phases here.
RUN bun run --cwd packages/federation build:cjs \
    && bun run --cwd packages/federation build:esm \
    && bun run --cwd packages/federation build:types
RUN bun run --filter @oxy.so/db build
RUN bun run --filter @oxy.so/utils build
RUN bun run --cwd packages/api tsc -p tsconfig.json

# ── Production dependency tree ────────────────────────────────────
# Native dependencies may need a compiler while installing, but the resulting
# node_modules is portable to the identical Alpine runtime below. Keeping the
# toolchain in this throwaway stage removes roughly 300 MiB from the final image.
FROM bun-node AS production-deps

RUN apk add --no-cache python3 make g++

WORKDIR /app

# Required peers belong to the runtime closure too. Omitting every peer leaves
# @oxy.so/db unable to resolve postgres/drizzle-orm from its own workspace even
# though the API declares both: Bun's isolated layout does not hoist API-local
# dependencies into sibling packages. Preserve the frozen peer graph.
COPY --from=workspace-manifests /app/ ./
# bun-version-check
RUN bun -e 'const pin = require("./package.json").packageManager; if (pin !== `bun@${Bun.version}`) { console.error(`image Bun ${Bun.version} is not package.json packageManager ${pin}`); process.exit(1); }' \
    && bun install --production --frozen-lockfile --filter @oxy.so/api \
    && rm -rf node_modules/ffmpeg-static node_modules/ffprobe-static \
              node_modules/.bun/ffmpeg-static@* node_modules/.bun/ffprobe-static@* \
    && rm -rf node_modules/.bun/@img+sharp-linux-*@* \
              node_modules/.bun/@img+sharp-libvips-linux-*@*

# Permanent removal: every materialized package is scanned before any build or
# publish. A cached/unreachable Forge copy is still forbidden.
RUN node -e 'const fs=require("node:fs"),path=require("node:path"); function scan(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,e.name); if(e.name==="node-forge" || e.name.startsWith("node-forge@"))throw Error("Retained Forge path: "+file); if(e.isDirectory())scan(file); else if(e.isFile() && e.name==="package.json" && JSON.parse(fs.readFileSync(file,"utf8")).name==="node-forge")throw Error("Retained Forge package: "+file);}} scan("node_modules"); console.log("Installed Forge copies: 0");'

# ── Production image: Bun ─────────────────────────────────────────
# The API, the asset-variant worker, the migrator and every one-shot run on Bun.
# Same digest-pinned image as `bun-bin` above, and Alpine (musl) like the stages
# that installed the production dependencies, so Sharp's linuxmusl binary in
# node_modules matches this libc. There is no Node in this image: the base puts
# a `node` on PATH that is a symlink to bun, so a stale `node ...` command still
# runs Bun — every command in this repo names `bun` explicitly.
#
# The API ran on node:24-alpine until 2026-10. Rolling back is reverting the
# change that made this switch; it moved this stage and every ECS command
# (deploy-ecs-image.sh, deploy-aws.yml, run-postgres-migrations.yml, the Kaana
# canary workflows) together.
FROM oven/bun:1.4.5-alpine@sha256:da816670775f4c2b4e990b6b1847cf5540dcdc721a42033dd331ce7a88ba6a3b

RUN apk add --no-cache ffmpeg curl

WORKDIR /app

COPY --from=production-deps /app/package.json ./
# bun-version-check: the runtime's own Bun against packageManager.
RUN bun -e 'const pin = require("./package.json").packageManager; if (pin !== `bun@${Bun.version}`) { console.error(`image Bun ${Bun.version} is not package.json packageManager ${pin}`); process.exit(1); }'
COPY --from=production-deps /app/packages packages/
COPY --from=production-deps /app/node_modules node_modules/

# Copy built artifacts. @oxy.so/db's dist is needed HERE and not only in the
# builder: `bun install --production` above resolves the same `workspace:*`, and
# both `dist/server.js` and the `packages/api/src` copied below for the one-shot
# admin scripts import the package at runtime.
COPY --from=builder /app/packages/api/dist packages/api/dist
COPY --from=builder /app/packages/core/dist packages/core/dist
COPY --from=builder /app/packages/telemetry/dist packages/telemetry/dist
COPY --from=builder /app/packages/mcp/dist packages/mcp/dist
COPY --from=builder /app/packages/protocol/dist packages/protocol/dist
COPY --from=builder /app/packages/contracts/dist packages/contracts/dist
COPY --from=builder /app/packages/federation/dist packages/federation/dist
COPY --from=builder /app/packages/db/dist packages/db/dist
COPY --from=builder /app/packages/utils/dist packages/utils/dist

# Copy admin scripts + their src dependencies so one-shot ECS tasks can run them
# via `bun run packages/api/scripts/<name>.ts`. Scripts intentionally live outside
# tsconfig's rootDir; they are executed with bun (which interprets TS on the fly)
# and import from packages/api/src/* + packages/core/src/* at runtime.
COPY --from=builder /app/packages/api/scripts packages/api/scripts
COPY --from=builder /app/packages/api/src packages/api/src
COPY --from=builder /app/packages/core/src packages/core/src
COPY --from=builder /app/packages/telemetry/src packages/telemetry/src

# The SQL migrations + their journal. `dist/db/migrate.js` (built above) reads
# them from a path resolved relative to itself, so this directory has to sit at
# packages/api/drizzle exactly as it does in the repo. Applied by a one-shot ECS
# task — see .github/workflows/run-postgres-migrations.yml.
#
# The migrator is drizzle-orm's, NOT the drizzle-kit CLI: drizzle-kit is a
# devDependency that `bun install --production` above deliberately leaves out,
# because it depends on esbuild, whose arm64/alpine postinstall breaks this
# image (PR #261). drizzle-orm is already a runtime dependency and ships the
# migrator, so migrations run from the same image the service runs.
COPY --from=builder /app/packages/api/drizzle-runtime packages/api/drizzle

# Fail the build at the layer that owns runtime completeness. ffmpeg/ffprobe
# must come from Alpine, Sharp's platform binding must LOAD under Bun (the
# runtime), the migrator must resolve, and the two redundant static-binary
# packages must not leak back in.
RUN command -v ffmpeg >/dev/null \
    && command -v ffprobe >/dev/null \
    && command -v bun >/dev/null \
    && bun -e "const p=require.resolve('sharp',{paths:['/app/packages/api']}); require(p)" \
    && bun -e "const r=require('node:module').createRequire('/app/packages/api/package.json'); r('@oxy.so/db/migrate')" \
    && test ! -d node_modules/ffmpeg-static \
    && test ! -d node_modules/ffprobe-static \
    && test ! -e packages/api/drizzle/meta/0000_snapshot.json \
    && test ! -e /usr/bin/python3 \
    && test ! -e /usr/bin/g++

# The runtime environment every Oxy task shares. These are the same in every
# deployment of this image, so they live here and not in each task definition;
# secrets and per-service endpoints are the only things a task definition adds.
ENV NODE_ENV=production \
    PORT=8080 \
    AWS_REGION=us-west-2

# Main API entry point. Exec form, and the base image's entrypoint execs it, so
# Bun is PID 1 and receives ECS's SIGTERM itself (server.ts drains and exits 0).
CMD ["bun", "packages/api/dist/server.js"]

# HTTP API port
EXPOSE 8080
