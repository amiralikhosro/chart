#!/bin/sh
set -eu
if [ "${RUN_DB_MIGRATE:-1}" = "1" ]; then
  echo "[api] running drizzle migrations…"
  drizzle-kit migrate --config=drizzle.config.ts
fi
exec "$@"
