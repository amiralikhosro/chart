#!/usr/bin/env bash
# Boot the full local stack: infra → migrate → wasm → ingest/gateway/alerts/broker → web+api.
# Usage: ./scripts/run.sh [--seed] [--skip-ingest] [--skip-wasm] [--help]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

LOG_DIR="${RUN_LOG_DIR:-$ROOT/.run}"
PIDS=()
SEED=0
SKIP_INGEST=0
SKIP_WASM=0

usage() {
  cat <<'EOF'
Boot the charting platform locally (bound on all interfaces for LAN devices).

  ./scripts/run.sh [options]

Options:
  --seed         Run the API seed:dev script after migrate
  --skip-ingest  Do not start the ingest service (charts need cached bars / another ingest)
  --skip-wasm    Skip the WASM build even if pkg/ is missing
  -h, --help     Show this help

Env:
  RUN_LOG_DIR    Directory for service logs (default: .run/)
  LAN_IP         Override detected LAN IPv4 (used in NEXT_PUBLIC_* / auth URLs)
  HTTPS_PROXY    HTTP proxy for ingest (Bybit / Binance perps); also read from .env

Services (Ctrl+C stops everything):
  docker        Postgres/TimescaleDB + Redis
  ingest        market-data backfill + live streams
  gateway       WebSocket gateway :4100
  alerts        price/script alert evaluator
  broker        paper-trading fills
  pnpm dev      web :3000 + api :4000 (0.0.0.0)
EOF
}

for arg in "$@"; do
  case "$arg" in
    --seed) SEED=1 ;;
    --skip-ingest) SKIP_INGEST=1 ;;
    --skip-wasm) SKIP_WASM=1 ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "Unknown option: $arg" >&2
      usage >&2
      exit 1
      ;;
  esac
done

log() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

need() {
  command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"
}

# Load KEY=VALUE lines from .env into the current shell (no shell execution).
load_dotenv() {
  local file="$1" line key val
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    [[ "$line" == *=* ]] || continue
    key="${line%%=*}"
    val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    key="${key#"${key%%[![:space:]]*}"}"
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    # Do not clobber variables already set in the environment.
    if [[ -z "${!key+x}" ]]; then
      export "$key=$val"
    fi
  done <"$file"
}

lan_ip() {
  if [[ -n "${LAN_IP:-}" ]]; then
    printf '%s\n' "$LAN_IP"
    return
  fi
  # Default-route src on the main table (Wi-Fi/Ethernet), not tun/VPN policy routes.
  local ip
  ip="$(ip -4 route show default 2>/dev/null | awk '
    /default/ {
      for (i = 1; i <= NF; i++) if ($i == "src") { print $(i + 1); exit }
    }')"
  if [[ -n "$ip" && "$ip" != 127.* ]]; then
    printf '%s\n' "$ip"
    return
  fi
  # Fall back: first RFC1918 address on a non-virtual interface.
  ip -4 -o addr show scope global 2>/dev/null | awk '
    $2 ~ /^(lo|docker|br-|veth|tun|tap|wg)/ { next }
    {
      split($4, a, "/")
      if (a[1] ~ /^192\.168\./ || a[1] ~ /^10\./ || a[1] ~ /^172\.(1[6-9]|2[0-9]|3[0-1])\./) {
        print a[1]; exit
      }
    }'
}

cleanup() {
  local pid
  for pid in "${PIDS[@]:-}"; do
    if kill -0 "$pid" 2>/dev/null; then
      kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

need docker
need pnpm
need cargo
need node

if [[ ! -f .env ]]; then
  [[ -f .env.example ]] || die ".env.example missing"
  cp .env.example .env
  log "created .env from .env.example — set BETTER_AUTH_SECRET (openssl rand -base64 32)"
fi

load_dotenv .env

# LBank WS tunnels break behind local HTTPS proxies that reset ~2 min; keep them direct.
# Spot gold/silver/oil quotes (Swissquote) also answer directly, without the VPN.
# Also exclude local infra so docker Postgres/Redis never go through the proxy.
LBANK_NO_PROXY="swissquote.com,lbkex.net,lbkex.com,lbank.com,openapi.lbank.com,lbkperp.lbank.com,localhost,127.0.0.1"
export NO_PROXY="${NO_PROXY:+$NO_PROXY,}$LBANK_NO_PROXY"
export no_proxy="$NO_PROXY"

# Whether something accepts connections on a local port.
port_open() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

# A local proxy that is not running (VPN app switched or stopped) would fail every request.
PROXY="${HTTPS_PROXY:-${https_proxy:-}}"
if [[ "$PROXY" =~ ^http://(127\.0\.0\.1|localhost):([0-9]+)/?$ ]] && ! port_open "${BASH_REMATCH[2]}"; then
  log "warning: nothing listens on HTTPS_PROXY=$PROXY; looking for another local proxy"
  unset HTTPS_PROXY https_proxy
fi

# Prefer an HTTP proxy already set in the environment/.env; else auto-detect common local inbounds.
if [[ -z "${HTTPS_PROXY:-}${https_proxy:-}" ]]; then
  if port_open 10809; then
    export HTTPS_PROXY="http://127.0.0.1:10809"
    log "HTTPS_PROXY=$HTTPS_PROXY (local VPN HTTP inbound)"
  elif port_open 20170; then
    export HTTPS_PROXY="http://127.0.0.1:20170"
    log "HTTPS_PROXY=$HTTPS_PROXY (v2rayA detected)"
  else
    log "no local proxy found; connecting directly"
  fi
else
  export HTTPS_PROXY="${HTTPS_PROXY:-$https_proxy}"
  log "HTTPS_PROXY=$HTTPS_PROXY"
fi
if [[ -n "${HTTPS_PROXY:-}" ]]; then export https_proxy="$HTTPS_PROXY"; fi

# Editor sandboxes point cargo at /tmp (often RAM with a quota): build in the repo instead.
if [[ "${CARGO_TARGET_DIR:-}" == /tmp/* ]]; then
  log "ignoring temporary CARGO_TARGET_DIR=$CARGO_TARGET_DIR"
  unset CARGO_TARGET_DIR
fi

LAN="$(lan_ip || true)"
if [[ -z "$LAN" ]]; then
  die "could not detect LAN IP; set LAN_IP=192.168.x.x"
fi

# Browser-facing URLs must be reachable from phones/tablets on the LAN (not localhost).
export WEB_ORIGIN="http://localhost:3000,http://${LAN}:3000"
export BETTER_AUTH_URL="http://${LAN}:4000"
export NEXT_PUBLIC_API_URL="http://${LAN}:4000"
export NEXT_PUBLIC_GATEWAY_URL="ws://${LAN}:4100/ws"

if grep -qE '^BETTER_AUTH_SECRET=(change-me|)$' .env 2>/dev/null; then
  log "warning: BETTER_AUTH_SECRET still looks like a placeholder"
fi

if [[ ! -d node_modules ]]; then
  log "pnpm install"
  pnpm install
fi

mkdir -p "$LOG_DIR"

log "infra:up (Postgres + Redis)"
pnpm infra:up

log "db:migrate"
pnpm --filter @repo/api db:migrate

if [[ "$SEED" -eq 1 ]]; then
  log "seed:dev"
  pnpm --filter @repo/api seed:dev
fi

if [[ "$SKIP_WASM" -eq 0 ]]; then
  if [[ ! -f packages/engine-wasm/pkg/engine.js ]]; then
    log "wasm (first build — may take a minute)"
    pnpm wasm
  else
    log "wasm already built (packages/engine-wasm/pkg)"
  fi
elif [[ ! -f packages/engine-wasm/pkg/engine.js ]]; then
  die "WASM pkg missing; run without --skip-wasm or: pnpm wasm"
fi

start_bg() {
  local name="$1"
  shift
  log "start $name → $LOG_DIR/$name.log"
  if command -v setsid >/dev/null 2>&1; then
    setsid "$@" >"$LOG_DIR/$name.log" 2>&1 &
  else
    "$@" >"$LOG_DIR/$name.log" 2>&1 &
  fi
  PIDS+=($!)
}

if [[ "$SKIP_INGEST" -eq 0 ]]; then
  start_bg ingest pnpm ingest
else
  log "skipping ingest"
fi
start_bg gateway pnpm gateway
start_bg alerts pnpm alerts
start_bg broker pnpm broker

log "dev on LAN → http://${LAN}:3000  (also http://localhost:3000)"
log "api http://${LAN}:4000 · gateway ws://${LAN}:4100/ws"
log "Rust service logs in $LOG_DIR/ — Ctrl+C stops everything"
pnpm dev
