#!/bin/sh
# Step 1b-2 verification: the real WebSocket transport over TCP.
#
# Unlike verify-step1b-tunnel.sh (which mocks the socket), this covers the
# handshake itself: credential carriage in both the header and a subprotocol,
# subprotocol negotiation, a real request driven through TunnelClient, binary
# payload integrity, and the readable `json` framing.
#
# Needs no DSH instance: a relay-shaped server and a fake upstream are enough,
# so it runs anywhere the plugin is built.
#
# Usage: sh probe/verify-step1b-ws.sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)

if [ ! -f "$repo_root/packages/dsh-remote/lib/websocket.js" ]; then
  echo "verify-step1b-ws: plugin not built; run 'npm --prefix packages/dsh-remote run build'" >&2
  exit 1
fi

if [ ! -d "$repo_root/packages/dsh-remote/node_modules/ws" ]; then
  echo "verify-step1b-ws: 'ws' is missing; run 'npm --prefix packages/dsh-remote install'" >&2
  exit 1
fi

node "$repo_root/probe/verify-step1b-ws.mjs"
