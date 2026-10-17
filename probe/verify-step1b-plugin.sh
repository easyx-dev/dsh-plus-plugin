#!/bin/sh
# Step 1b-3 verification: the plugin itself, wired to a real relay over TCP.
#
# The other scripts verify the forwarder, the client, and the transport as
# separate units. This one boots DSH with the plugin actually mounted and
# `relayUrl` configured, then carries a browser request all the way through:
#
#   mock relay ──WSS──> plugin (in DSH) ──HTTP──> real DSH listener
#
# That is what catches wiring mistakes a unit test cannot see: a misnamed config
# field, a tunnel that never starts, or a port read from the wrong place.
#
# The plugin is deliberately started *before* the relay exists, so the reconnect
# path is exercised too.
#
# Usage: sh probe/verify-step1b-plugin.sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
plugin_entry="$repo_root/packages/dsh-remote/lib/index.js"
probe_home="${TMPDIR:-/tmp}/dsh-step1b-plugin-$$"
overlay="$probe_home/overlay.yml"
out_log="$probe_home/out.log"
err_log="$probe_home/err.log"

if [ ! -f "$plugin_entry" ]; then
  echo "verify-step1b-plugin: plugin not built; run 'npm --prefix packages/dsh-remote run build'" >&2
  exit 1
fi

mkdir -p "$probe_home"

# A free loopback port for the relay. There is a small race between closing the
# probe listener and the relay binding it; the range is large and this runs on a
# developer machine, so a collision surfaces as a clear bind error rather than a
# silent wrong result.
relay_port=$(node -e '
const net = require("node:net")
const s = net.createServer()
s.listen(0, "127.0.0.1", () => {
  process.stdout.write(String(s.address().port))
  s.close()
})
')

# The plugin is mounted by the overlay, with the credential and framing set as a
# real deployment would. `dev.example` must be trusted or /api answers 403.
cat > "$overlay" <<YAML
- insert:
    - id: dsh-remote
      name: '$plugin_entry'
      config:
        relayUrl: 'ws://127.0.0.1:$relay_port/tunnel'
        publicHost: 'dev.example'
        deviceKey: 'probe-device-key'
        deviceName: 'probe-machine'
        framing: hybrid
- id: connection
  config:
    trustedHosts: ['dev.example']
YAML

echo "verify-step1b-plugin: DSH_HOME=$probe_home, relay will listen on $relay_port"
# The relay is not up yet on purpose: the plugin must retry and connect anyway.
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
  echo "verify-step1b-plugin: FAILED — no URL line within ${waited}s" >&2
  head -30 "$err_log" >&2 || true
  exit 1
fi

launch_token=$(grep -oE 'token=[A-Za-z0-9_-]+' "$out_log" | head -1 | cut -d= -f2)
if [ -z "$launch_token" ]; then
  echo "verify-step1b-plugin: FAILED — no launch token in the URL line" >&2
  exit 1
fi

echo "verify-step1b-plugin: DSH bound on $bound_port; plugin should be retrying"
if ! grep -q 'upstream target is' "$err_log"; then
  echo "verify-step1b-plugin: plugin did not report a resolved port:" >&2
  grep 'dsh-remote' "$err_log" >&2 || true
  exit 1
fi

node "$repo_root/probe/verify-step1b-plugin.mjs" "$bound_port" "$launch_token" "$relay_port"
