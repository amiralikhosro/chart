#!/usr/bin/env bash
# Bootstrap Charting on an Oracle Cloud (or any Ubuntu) VM with Docker.
# Run as a user in the docker group (or root) from the repo root:
#   bash scripts/oci-bootstrap.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .env ]]; then
  echo "Missing .env — copy .env.production.example to .env and fill PUBLIC_HOST, BETTER_AUTH_SECRET, RESEND_API_KEY"
  exit 1
fi

# shellcheck disable=SC1091
set -a
# Compose expands ${PUBLIC_HOST}; export for child processes too.
# shellcheck source=/dev/null
source .env
set +a

if [[ -z "${PUBLIC_HOST:-}" || "${PUBLIC_HOST}" == "YOUR_PUBLIC_IP_OR_DOMAIN" ]]; then
  echo "Set PUBLIC_HOST in .env to this VM's public IP or domain"
  exit 1
fi
if [[ -z "${RESEND_API_KEY:-}" || "${RESEND_API_KEY}" == "re_xxxxxxxx" ]]; then
  echo "Set RESEND_API_KEY in .env (https://resend.com)"
  exit 1
fi
if [[ -z "${BETTER_AUTH_SECRET:-}" ]] || grep -qiE 'change-?me|REPLACE_WITH' <<<"${BETTER_AUTH_SECRET}"; then
  echo "Set a real BETTER_AUTH_SECRET (openssl rand -base64 32)"
  exit 1
fi

# Expand URLs if the file still has ${PUBLIC_HOST} literals for non-compose tools.
export WEB_ORIGIN="${WEB_ORIGIN:-http://${PUBLIC_HOST}:3000}"
export BETTER_AUTH_URL="${BETTER_AUTH_URL:-http://${PUBLIC_HOST}:4000}"
export NEXT_PUBLIC_API_URL="${NEXT_PUBLIC_API_URL:-http://${PUBLIC_HOST}:4000}"
export NEXT_PUBLIC_GATEWAY_URL="${NEXT_PUBLIC_GATEWAY_URL:-ws://${PUBLIC_HOST}:4100/ws}"
export NODE_ENV=production

echo "==> PUBLIC_HOST=${PUBLIC_HOST}"
echo "==> web ${WEB_ORIGIN}  api ${BETTER_AUTH_URL}  ws ${NEXT_PUBLIC_GATEWAY_URL}"

if ! command -v docker >/dev/null; then
  echo "==> installing Docker"
  curl -fsSL https://get.docker.com | sh
  usermod -aG docker "${SUDO_USER:-$USER}" || true
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "docker compose plugin missing — install docker-compose-plugin"
  exit 1
fi

# Mirror-friendly base images (useful from regions that block Docker Hub).
pull_tag() {
  local local="$1" remote="$2"
  if ! docker image inspect "$local" >/dev/null 2>&1; then
    echo "==> pulling $remote → $local"
    docker pull "$remote"
    docker tag "$remote" "$local"
  fi
}
pull_tag rust:1-bookworm docker.m.daocloud.io/library/rust:1-bookworm || \
  pull_tag rust:1-bookworm rust:1-bookworm
pull_tag node:24-bookworm docker.m.daocloud.io/library/node:24-bookworm || \
  pull_tag node:24-bookworm node:24-bookworm

if [[ ! -f packages/engine-wasm/pkg/engine.js ]]; then
  if ! command -v pnpm >/dev/null || ! command -v wasm-pack >/dev/null; then
    echo "Need packages/engine-wasm/pkg (run pnpm wasm on a machine with Rust/wasm-pack), or install Node+pnpm+wasm-pack here"
    exit 1
  fi
  echo "==> pnpm wasm"
  pnpm install --frozen-lockfile
  pnpm wasm
fi

echo "==> cargo release (Linux)"
docker run --rm \
  -v "${PWD}:/app" \
  -w /app \
  -e CARGO_TARGET_DIR=/app/target-docker \
  rust:1-bookworm \
  sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends pkg-config libssl-dev >/dev/null && cargo build --release -p gateway -p ingest -p alerts -p broker && mkdir -p target/release && cp -f target-docker/release/gateway target-docker/release/ingest target-docker/release/alerts target-docker/release/broker target/release/'

COMPOSE=(docker compose --env-file .env -f docker-compose.yml -f docker-compose.prod.yml --profile full)

echo "==> compose up"
"${COMPOSE[@]}" up -d --build postgres redis
"${COMPOSE[@]}" up -d --wait postgres redis
"${COMPOSE[@]}" up -d --build
"${COMPOSE[@]}" ps

echo ""
echo "Open http://${PUBLIC_HOST}:3000"
echo "OCI: open ingress TCP 3000, 4000, 4100 (and 22) on the VCN security list / NSG."
echo "Sign-up OTP mail goes through Resend (MAIL_FROM=${MAIL_FROM:-Charting <onboarding@resend.dev>})."
