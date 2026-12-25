#!/bin/bash
# Workspace-only, disposable product cache. Never point this at persistent data.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local/redis-dev
cd .local/redis-dev
dist=redis-8.12.2
if [[ ! -x "$dist/src/redis-server" || ! -x "$dist/src/redis-cli" ]]; then
  if [[ ! -f "$dist.tar.gz" ]]; then
    curl -fsSL --retry 2 "https://download.redis.io/releases/$dist.tar.gz" -o "$dist.tar.gz.part"
    mv "$dist.tar.gz.part" "$dist.tar.gz"
  fi
  printf '%s  %s\n' 4e8d8d5d9922eff2357a1c091bf1dc88438c3cded5dd1a826b38d0a8dd667c00 "$dist.tar.gz" | shasum -a 256 -c -
  tar -xzf "$dist.tar.gz"
  make -C "$dist" -j4 redis-server redis-cli
fi
case "${1:-start}" in
  start)
    exec "$dist/src/redis-server" --bind 127.0.0.1 --protected-mode yes --port 6379 \
      --save "" --appendonly no --maxmemory 64mb --maxmemory-policy allkeys-lru ;;
  cli)
    shift
    exec "$dist/src/redis-cli" -h 127.0.0.1 -p 6379 "$@" ;;
  *) echo 'Use start or cli [command]' >&2; exit 1 ;;
esac
