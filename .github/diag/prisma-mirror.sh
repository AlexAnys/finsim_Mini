#!/usr/bin/env bash
# Read-only network check from the server (2026-12-20): can the Prisma engine files be fetched
# from the China npm mirror, and how does it compare with Prisma's own overseas CDN, in daytime CST?
set -u
H=c2990dca591cba766e3b7ef5d9e8a84796e47ab7   # @prisma/engines 6.19.3
P=linux-musl-openssl-3.0.x
echo "time $(date '+%F %T %Z')"
echo "disk free: $(df -Pk /var/lib/docker | awk 'NR==2{printf "%.1fG (%s used)", $4/1048576, $5}')"
for base in https://registry.npmmirror.com/-/binary/prisma https://binaries.prisma.sh; do
  for f in libquery_engine.so.node.gz libquery_engine.so.node.gz.sha256 libquery_engine.so.node.sha256 schema-engine.gz schema-engine.gz.sha256 schema-engine.sha256; do
    curl -sS -L -m 150 -o /dev/null -w "${base#https://} $f -> %{http_code} %{size_download}B %{time_total}s\n" "$base/all_commits/$H/$P/$f" 2>&1 | tail -1
  done
done
echo "== end-to-end: npm install @prisma/engines 6.19.3 in node:22-alpine with the mirror"
timeout 400 docker run --rm -e PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma node:22-alpine sh -c '
  cd /tmp && npm init -y >/dev/null && npm config set registry https://registry.npmmirror.com &&
  s=$(date +%s); npm install --no-audit --no-fund prisma@6.19.3 @prisma/client@6.19.3 >/tmp/i.log 2>&1; rc=$?;
  echo "npm install exit $rc after $(( $(date +%s) - s ))s"; [ $rc = 0 ] || tail -15 /tmp/i.log;
  ls -la node_modules/@prisma/engines/ 2>/dev/null | grep -E "engine|\.node" ;
  ./node_modules/.bin/prisma --version 2>&1 | grep -iE "engine|prisma " | head -6' 2>&1
echo "e2e exit $?"
