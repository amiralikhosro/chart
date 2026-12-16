#!/bin/bash
set -euo pipefail
cd /app
corepack enable
corepack prepare pnpm@12.14.0 --activate

# Keep the prebuilt wasm package; skip wasm-pack inside this container.
node <<'NODE'
const fs = require('fs');
const p = 'packages/engine-wasm/package.json';
const j = JSON.parse(fs.readFileSync(p, 'utf8'));
j.scripts = { build: 'node -e "process.exit(0)"' };
fs.writeFileSync(p, JSON.stringify(j, null, 2));
NODE

pnpm install --frozen-lockfile
pnpm --filter @repo/api build
pnpm --filter @repo/web build

rm -rf .docker-out/api
mkdir -p .docker-out
pnpm --filter @repo/api deploy --prod --legacy .docker-out/api

echo BUILD_OK
ls -lh apps/web/.next/standalone/apps/web/server.js
ls -lh .docker-out/api/dist/server.js
test -e apps/web/.next/standalone/apps/web/node_modules/next/package.json && echo NEXT_OK
ls apps/web/.next/standalone/node_modules/.pnpm | head
