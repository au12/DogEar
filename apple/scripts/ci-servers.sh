#!/bin/sh
# Starts a DogEar server with the demo notes on each port given (for CI), and waits for them.
set -eu
for port in "$@"; do
  mkdir -p "ci-$port/config" "ci-$port/notes"
  sh scripts/demo-notes.sh "ci-$port/notes"
  cp icon.png "ci-$port/notes/alex/_resources/fence-plan.png"
  PORT=$port DOGEAR_CONFIG="$PWD/ci-$port/config" DOGEAR_NOTES="$PWD/ci-$port/notes" \
    DOGEAR_ADMIN_USER=alex DOGEAR_ADMIN_PASSWORD=correct-horse-battery \
    nohup node server/dist/index.js > "server-$port.log" 2>&1 &
done
for port in "$@"; do
  for i in $(seq 1 60); do curl -sf "http://localhost:$port/healthz" > /dev/null && break; sleep 1; done
  curl -sf "http://localhost:$port/healthz" && echo " (port $port)"
done
