#!/bin/sh
# Step 1b verification: the outbound tunnel client, end to end, in one process.
#
#   mock relay ──frames──> TunnelClient ──HTTP──> real DSH listener
#
# Proves, with an isolated DSH_HOME so ~/.dsh is never touched:
#   1. framing negotiation picks the mode the client prefers;
#   2. a plain HTTP request traverses the tunnel to real DSH;
#   3. the token -> cookie exchange survives the frame round trip;
#   4. an authenticated request succeeds, so Host and cookie stayed intact;
#   5. a WebSocket upgrade on /api/remote.mux reaches 101 through the tunnel;
#   6. all of the above under both framing modes.
#
# Usage: sh probe/verify-step1b-tunnel.sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
tunnel_module="$repo_root/packages/dsh-remote/lib/tunnel.js"
probe_home="${TMPDIR:-/tmp}/dsh-step1b-home-$$"
overlay="$probe_home/overlay.yml"
out_log="$probe_home/out.log"
err_log="$probe_home/err.log"

if [ ! -f "$tunnel_module" ]; then
  echo "verify-step1b: tunnel not built at $tunnel_module" >&2
  echo "verify-step1b: run 'npm --prefix packages/dsh-remote run build' first" >&2
  exit 1
fi

mkdir -p "$probe_home"

# The tunnel client needs no plugin mounted: it is driven directly, so only the
# trust fence has to be configured for the public authority to be accepted.
cat > "$overlay" <<'YAML'
- id: connection
  config:
    trustedHosts: ['dev.example']
YAML

echo "verify-step1b: starting DSH with an isolated DSH_HOME=$probe_home"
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
  echo "verify-step1b: FAILED — no URL line within ${waited}s" >&2
  head -20 "$err_log" >&2 || true
  exit 1
fi

launch_token=$(grep -oE 'token=[A-Za-z0-9_-]+' "$out_log" | head -1 | cut -d= -f2)
if [ -z "$launch_token" ]; then
  echo "verify-step1b: FAILED — no launch token in the URL line" >&2
  exit 1
fi

echo "verify-step1b: listener bound on port $bound_port"
node "$repo_root/probe/verify-step1b-tunnel.mjs" "$bound_port" "$launch_token"
