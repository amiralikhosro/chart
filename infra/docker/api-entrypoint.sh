#!/bin/sh
set -eu
if [ "${RUN_DB_MIGRATE:-1}" = "1" ]; then
  echo "[api] running drizzle migrations…"
  node migrate.mjs
fi
exec "$@"
