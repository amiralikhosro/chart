# Build Linux artifacts and run the full stack in Docker.
# Usage: pwsh scripts/docker-up.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

if (-not (Test-Path .env)) { throw 'Missing .env — copy .env.example and set BETTER_AUTH_SECRET' }

function Ensure-Image($local, $remote) {
  docker image inspect $local 2>$null | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Write-Host "==> pulling $remote"
    docker pull $remote
    docker tag $remote $local
  }
}

Ensure-Image 'rust:1-bookworm' 'docker.m.daocloud.io/library/rust:1-bookworm'
Ensure-Image 'node:24-bookworm' 'docker.m.daocloud.io/library/node:24-bookworm'

if (-not (Test-Path 'packages/engine-wasm/pkg/engine.js')) {
  Write-Host '==> wasm (host)'
  pnpm wasm
}

Write-Host '==> cargo release inside Linux container'
docker run --rm `
  -v "${PWD}:/app" `
  -w /app `
  -e CARGO_TARGET_DIR=/app/target-docker `
  rust:1-bookworm `
  sh -c 'apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev && cargo build --release -p gateway -p ingest -p alerts -p broker && mkdir -p target/release && cp -f target-docker/release/gateway target-docker/release/ingest target-docker/release/alerts target-docker/release/broker target/release/'

Write-Host '==> docker compose up --build'
docker compose --env-file .env up -d --build postgres redis
docker compose --env-file .env up -d --wait postgres redis

Write-Host '==> drizzle migrate (host)'
$env:DATABASE_URL = 'postgres://app:app@localhost:5432/app'
pnpm --filter @repo/api db:migrate

docker compose --env-file .env up -d --build
docker compose --env-file .env ps
Write-Host 'Open http://localhost:3000'
