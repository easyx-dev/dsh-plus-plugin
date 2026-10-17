#!/bin/sh
# Step 1a verification: the upstream forwarder against a real DSH.
#
# Proves, with an isolated DSH_HOME so ~/.dsh is never touched:
#   1. plain HTTP forwarding (GET / and /api) with the public Host replayed;
#   2. the token -> cookie exchange, including the cookie's security attributes;
#   3. a real WebSocket 101 upgrade on /api/remote.mux with that cookie.
#
# Usage: sh probe/verify-step1-upstream.sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
forwarder="$repo_root/packages/dsh-remote/lib/upstream.js"
probe_home="${TMPDIR:-/tmp}/dsh-step1-home-$$"
overlay="$probe_home/overlay.yml"
out_log="$probe_home/out.log"
err_log="$probe_home/err.log"

if [ ! -f "$forwarder" ]; then
  echo "verify-step1: forwarder not built at $forwarder" >&2
  echo "verify-step1: run 'npm --prefix packages/dsh-remote run build' first" >&2
  exit 1
fi

mkdir -p "$probe_home"

# Only the trust fence is configured: the plugin is not needed to exercise the
# forwarder, and step 0 already covers plugin loading.
cat > "$overlay" <<'YAML'
- id: connection
  config:
    trustedHosts: ['dev.example']
YAML

echo "verify-step1: starting DSH with an isolated DSH_HOME=$probe_home"
DSH_HOME="$probe_home" dsh --profile web --patch "$overlay" --no-open --port 0 \
  >"$out_log" 2>"$err_log" &
dsh_pid=$!
cleanup() {
  kill "$dsh_pid" 2>/dev/null || true
  wait "$dsh_pid" 2>/dev/null || true
  rm -rf "$probe_home"
}
trap cleanup EXIT INT TERM

waited=0
bound_port=""
while [ "$waited" -lt 60 ]; do
  if grep -q 'dsh web:' "$out_log" 2>/dev/null; then
    bound_port=$(grep -oE '127\.0\.0\.1:[0-9]+' "$out_log" | head -1 | cut -d: -f2)
    break
  fi
  sleep 1
  waited=$((waited + 1))
done

if [ -z "$bound_port" ]; then
  echo "verify-step1: FAILED — no URL line within ${waited}s" >&2
  head -20 "$err_log" >&2 || true
  exit 1
fi

launch_token=$(grep -oE 'token=[A-Za-z0-9_-]+' "$out_log" | head -1 | cut -d= -f2)
if [ -z "$launch_token" ]; then
  echo "verify-step1: FAILED — no launch token in the URL line" >&2
  exit 1
fi

echo "verify-step1: listener bound on port $bound_port"
DSH_PORT="$bound_port" DSH_TOKEN="$launch_token" \
  node "$repo_root/probe/verify-step1-upstream.mjs" "$bound_port" "$launch_token"
