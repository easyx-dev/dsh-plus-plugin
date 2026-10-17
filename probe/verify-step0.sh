#!/bin/sh
# Step 0 load verification for the dsh-remote plugin.
#
# Proves, without touching ~/.dsh, that:
#   1. the plugin loads and passes engines.dsh admission;
#   2. ctx.webServer.port is readable from apply();
#   3. an inbound Host header survives to the Host side unchanged.
#
# Usage: sh probe/verify-step0.sh [port-for-run]
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
plugin_entry="$repo_root/packages/dsh-remote/lib/index.js"
probe_home="${TMPDIR:-/tmp}/dsh-step0-home-$$"
overlay="$probe_home/overlay.yml"
out_log="$probe_home/out.log"
err_log="$probe_home/err.log"
port="${1:-0}"

if [ ! -f "$plugin_entry" ]; then
  echo "verify-step0: plugin entry not built at $plugin_entry" >&2
  echo "verify-step0: run 'npm --prefix packages/dsh-remote run build' first" >&2
  exit 1
fi

# The probe HOME is isolated so this never reads or writes the operator's ~/.dsh.
mkdir -p "$probe_home"

# The entry is written as an absolute path because this generated overlay lives
# inside the scratch HOME; probe/step0.yml shows the patch-relative form.
cat > "$overlay" <<YAML
- insert:
    - id: dsh-remote
      name: '$plugin_entry'
      config:
        diagnosticProbeRoute: true
- id: connection
  config:
    trustedHosts: ['dev.example']
YAML

echo "verify-step0: starting DSH with an isolated DSH_HOME=$probe_home"

DSH_HOME="$probe_home" dsh --profile web --patch "$overlay" \
  --no-open --port "$port" >"$out_log" 2>"$err_log" &
dsh_pid=$!
# Stop the probe process and remove its scratch HOME on every exit path.
cleanup() {
  kill "$dsh_pid" 2>/dev/null || true
  wait "$dsh_pid" 2>/dev/null || true
  rm -rf "$probe_home"
}
trap cleanup EXIT INT TERM

# Wait for the URL line, which the launcher prints once the listener is bound.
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
  echo "verify-step0: FAILED — no URL line within ${waited}s" >&2
  # Report before cleanup removes the scratch HOME.
  head -20 "$err_log" >&2 || true
  exit 1
fi

echo "verify-step0: listener bound on port $bound_port"
failures=0

check() {
  label="$1"
  pattern="$2"
  if grep -q "$pattern" "$err_log"; then
    echo "  ok   $label"
  else
    echo "  FAIL $label (expected: $pattern)" >&2
    failures=$((failures + 1))
  fi
}

echo "verify-step0: plugin is active (declared, not disabled)"
if grep -q 'dsh-remote' "$err_log"; then
  echo "  ok   step-0 diagnostics present"
else
  echo "  FAIL no dsh-remote diagnostics; plugin did not activate" >&2
  failures=$((failures + 1))
fi

echo "verify-step0: port readable from apply()"
# Port readiness is asserted on the messages the plugin actually emits. The
# load-time line proves `apply()` already sees a bound port (docs/02 V1); the
# upstream line proves the async resolution path completed and named a target.
check "port observed at load time" 'loaded: .*port=[0-9][0-9]*'
check "upstream target resolved" 'upstream target is http://127\.0\.0\.1:[0-9][0-9]*'

echo "verify-step0: Host header survives to the Host side"
curl -s -H "Host: dev.example" -H "Origin: https://dev.example" \
  "http://127.0.0.1:$bound_port/dsh-remote-probe" >/dev/null 2>&1 || true
check "public Host reached the plugin" 'probe GET host=dev\.example'

echo "verify-step0: browser-trust fence still refuses an untrusted authority"
status=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: evil.example" \
  -H "Origin: https://evil.example" "http://127.0.0.1:$bound_port/api" || true)
if [ "$status" = "403" ]; then
  echo "  ok   untrusted Host refused with 403"
else
  echo "  FAIL untrusted Host returned $status (expected 403)" >&2
  failures=$((failures + 1))
fi

echo "verify-step0: trusted authority passes the fence (401 = authenticated-but-no-cookie)"
status=$(curl -s -o /dev/null -w '%{http_code}' -H "Host: dev.example" \
  "http://127.0.0.1:$bound_port/api" || true)
if [ "$status" = "401" ]; then
  echo "  ok   trusted Host reaches authentication with 401"
else
  echo "  FAIL trusted Host returned $status (expected 401)" >&2
  failures=$((failures + 1))
fi

if [ "$failures" -eq 0 ]; then
  echo "verify-step0: PASS"
else
  echo "verify-step0: $failures check(s) failed" >&2
fi
exit "$failures"
