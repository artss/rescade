#!/bin/sh
# Tests of postgres sources against real servers (postgres:10, 16 and 19 by default) and a real restic:
# the servers and the test runner (scripts/pg-test/Dockerfile) run in Docker, on a network of their own.
#   RESCADE_RESTIC         restic to use (a static Linux build; default: restic from PATH)
#   RESCADE_PG_VERSIONS    server versions, e.g. "10 19" (default "10 16 19")
#   RESCADE_IMAGE          also check this rescade image against the servers (validate --online, run --local)
# Arguments go to vitest.
set -eu
cd "$(dirname "$0")/.."
restic=$(realpath "${RESCADE_RESTIC:-$(command -v restic)}")
versions=${RESCADE_PG_VERSIONS:-"10 16 19"}
id=$$
net=rescade-pg-$id

cleanup() {
  for v in $versions; do docker rm -f "rescade-pg$v-$id" >/dev/null 2>&1 || true; done
  docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

docker network create "$net" >/dev/null
servers=""
for v in $versions; do
  docker run -d --name "rescade-pg$v-$id" --network "$net" --network-alias "pg$v" \
    -e POSTGRES_PASSWORD=postgres "postgres:$v" >/dev/null
  servers="$servers${servers:+,}$v=pg$v"
done
docker build -q -t rescade-pg-test scripts/pg-test >/dev/null

docker run --rm --network "$net" --user "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:$PWD" -w "$PWD" -v "$restic:/usr/local/bin/restic:ro" \
  -e RESCADE_RESTIC=/usr/local/bin/restic -e RESCADE_PG_SERVERS="$servers" -e RESCADE_PG_PASSWORD=postgres \
  -e RESCADE_PG_BIN_DIR=/usr/lib/postgresql/19/bin -e RESCADE_PG_OLD_BIN_DIR=/usr/lib/postgresql/17/bin \
  rescade-pg-test node_modules/.bin/vitest run --config vitest.pg.config.ts "$@"

if [ -n "${RESCADE_IMAGE:-}" ]; then
  # the image: its own client and restic, the config as the tests left the servers (role app, databases app, wiki)
  conf=$(mktemp -d)
  trap 'rm -rf "$conf"; cleanup' EXIT INT TERM
  {
    echo "repos:"
    echo "  local: { path: /tmp/repo, password: pw, retention: { last: 2 } }"
    echo "sources:"
    for v in $versions; do
      echo "  pg$v-app: { type: postgres, host: pg$v, user: app, password: apppw, databases: [app] }"
      echo "  pg$v-both: { type: postgres, host: pg$v, user: app, password: apppw, databases: [app, wiki] }"
      echo "  pg$v-all: { type: postgres, host: pg$v, user: postgres, password: postgres, databases: all }"
    done
    echo "cascades:"
    echo "  dumps:"
    echo "    steps:"
    for v in $versions; do
      for s in app both all; do echo "      - backup: { source: pg$v-$s, repo: local }"; done
    done
    echo "      - retain: { repo: local }"
  } > "$conf/rescade.yaml"
  chmod -R a+rX "$conf"
  docker run --rm --network "$net" -v "$conf:/etc/rescade/config:ro" --entrypoint sh "$RESCADE_IMAGE" -c '
    set -e
    restic version
    pg_dump --version
    rescade validate --online
    RESCADE_DATA_DIR=/tmp/data rescade run --local dumps
    RESTIC_REPOSITORY=/tmp/repo RESTIC_PASSWORD=pw restic snapshots --compact'
fi
