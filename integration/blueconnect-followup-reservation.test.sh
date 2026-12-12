#!/bin/sh
# Disposable Redis only. Never point this test at a shared or production Redis.
set -eu
script="${1:-/qa/blueconnect-followup-reservation.lua}"
tmp=$(mktemp -d)
trap 'redis-cli -s "$tmp/redis.sock" shutdown nosave >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
redis-server --port 0 --unixsocket "$tmp/redis.sock" --unixsocketperm 700 --save '' --appendonly no --maxmemory 32mb --maxmemory-policy noeviction --daemonize yes --pidfile "$tmp/redis.pid" --logfile "$tmp/redis.log"
r() { redis-cli -s "$tmp/redis.sock" --raw "$@"; }
key=blueconnect:followup:v1:$(printf '%064d' 1)
key2=blueconnect:followup:v1:$(printf '%064d' 2)
call() { r --eval "$script" "$1" , "$2" "$3" "$4" 1797000000000 "${5:-}"; }
assert() { if [ "$1" != "$2" ]; then printf 'FAIL: expected %s got %s\n' "$2" "$1" >&2; exit 1; fi; }
# 16 concurrent claims, only one owner may proceed.
for i in $(seq 1 16); do
  (call "$key" claim "synthetic_owner_$i" 9001 > "$tmp/claim.$i") &
done
wait
assert "$(awk 'FNR==1 && $0=="claimed" {n++} END {print n+0}' "$tmp"/claim.*)" 1
echo "PASS concurrent claim (16 contenders, one winner)"
owner=$(r HGET "$key" owner)
assert "$(r TTL "$key")" -1
echo "PASS no automatic expiration or retry"
assert "$(call "$key" accepted "incorrect_owner_99" 9001 wamid.synthetic | tail -1)" ownership_mismatch
assert "$(call "$key" accepted "$owner" 9002 wamid.synthetic | tail -1)" ownership_mismatch
echo "PASS owner and schedule correlation"
assert "$(call "$key" accepted "$owner" 9001 | tail -1)" missing_receipt
echo "PASS missing receipt blocked"
assert "$(call "$key" unknown "$owner" 9001 | head -1)" unknown
assert "$(call "$key" claim synthetic_owner_99 9001 | tail -1)" unknown
assert "$(call "$key" cancelled "$owner" 9001 | tail -1)" terminal_or_unknown_state
echo "PASS unknown outcome cannot be reclaimed or cancelled"
assert "$(call "$key" accepted "$owner" 9001 wamid.synthetic | head -1)" accepted
assert "$(call "$key" accepted "$owner" 9001 wamid.other | tail -1)" receipt_conflict
assert "$(call "$key" accepted "$owner" 9001 wamid.synthetic | tail -1)" already_recorded
assert "$(call "$key" claim synthetic_owner_99 9001 | tail -1)" accepted
echo "PASS receipt reconciliation and terminal acceptance"
assert "$(call "$key2" claim synthetic_owner_99 9002 | head -1)" claimed
assert "$(call "$key2" cancelled synthetic_owner_99 9002 | head -1)" cancelled
assert "$(call "$key2" claim synthetic_owner_98 9002 | tail -1)" cancelled
echo "PASS cancelled intent cannot be reclaimed"
assert "$(call invalid claim synthetic_owner_99 9001 | tail -1)" invalid_input
assert "$(call "$key" claim short 9001 | tail -1)" invalid_input
echo "PASS invalid input rejected"
echo "8/8 Redis reservation checks passed (synthetic, isolated)"
