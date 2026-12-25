#!/usr/bin/env bash
# Disposable local PostgreSQL 16 for one checkout or worktree.
#   local-pg.sh start   prints the DATABASE_URL to use
#   local-pg.sh stop    stops this checkout's server and deletes its data
# The test runners use a fixed database name, so parallel checkouts must never
# share a server. Each checkout gets its own free port and data directory.
set -euo pipefail

bin="${PGBIN:-/usr/lib/postgresql/16/bin}"
root="$(git rev-parse --show-toplevel)"
dir="/tmp/flytally-pg-$(printf '%s' "$root" | cksum | cut -d' ' -f1)"

# PostgreSQL refuses to run as root.
as_pg() { if [ "$(id -u)" = 0 ]; then (cd / && runuser -u postgres -- "$@"); else "$@"; fi; }
running() { [ -d "$dir/data" ] && as_pg "$bin/pg_ctl" -D "$dir/data" status >/dev/null 2>&1; }

case "${1:-}" in
  start)
    [ -x "$bin/initdb" ] || { echo "PostgreSQL 16 not found in $bin" >&2; exit 1; }
    if ! running; then
      rm -rf "$dir"
      mkdir -m 700 "$dir"
      if [ "$(id -u)" = 0 ]; then chown postgres "$dir"; fi
      port="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
      as_pg "$bin/initdb" -D "$dir/data" -U flytally --auth=trust >/dev/null
      as_pg "$bin/pg_ctl" -w -D "$dir/data" -l "$dir/server.log" \
        -o "-p $port -k $dir -c listen_addresses=127.0.0.1" start >/dev/null
      psql -qX "postgresql://flytally@127.0.0.1:$port/postgres" -c "CREATE DATABASE flytally_currency_test"
    fi
    port="$(as_pg sed -n 4p "$dir/data/postmaster.pid")"
    echo "postgresql://flytally@127.0.0.1:$port/flytally_currency_test"
    ;;
  stop)
    if running; then as_pg "$bin/pg_ctl" -w -m fast -D "$dir/data" stop >/dev/null; fi
    rm -rf "$dir"
    ;;
  *) echo "usage: local-pg.sh start|stop" >&2; exit 2 ;;
esac
