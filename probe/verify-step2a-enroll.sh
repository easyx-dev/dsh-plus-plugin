#!/bin/sh
# 第 2a 步 · 插件侧验证：注册码换取设备密钥并持久化
#
# 验证三件事（前两个是「换取」，第三个是「持久化」）：
#   ① 首次启动：用 enrollCode 调 relay 换取密钥，并写入 DSH 凭据库
#   ② 换取成功后隧道立即建立（凭据真的可用）
#   ③ **重启后复用凭据库中的密钥，不再换取**（注册码一次性，再换必然失败）
#
# ③ 是这一步的关键断言：它同时证明「写入成功」与「读取优先级正确」。
# 若插件每次都重新换取，第二次会因注册码已消费而失败——而这个失败只在
# 重启时才暴露，属于典型「上线才发现」的问题。
#
# 需要：relay 已构建、数据库可达、dsh CLI 在 PATH 中。
#
# 用法：sh probe/verify-step2a-enroll.sh
set -eu

plugin_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
relay_repo="${RELAY_REPO:-$(CDPATH= cd -- "$plugin_repo/../dsh-plus-relay" && pwd -P)}"
work="${TMPDIR:-/tmp}/dsh-enroll-$$"
port="${RELAY_PORT:-3703}"
public_host="enroll.example"

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:123456@127.0.0.1:5432/dsh_plus_relay_dev}"
JWT_SECRET="${JWT_SECRET:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
export DATABASE_URL JWT_SECRET

mkdir -p "$work"
home="$work/home"
overlay="$work/overlay.yml"
relay_log="$work/relay.log"
failures=0
note() { echo "verify-enroll: $*"; }
fail() { echo "verify-enroll: FAIL $*" >&2; failures=$((failures + 1)); }

cleanup() {
	for pid in "${dsh_pid:-}" "${relay_pid:-}"; do
		[ -n "$pid" ] && { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; }
	done
	rm -rf "$work"
}
trap cleanup EXIT INT TERM

if [ ! -f "$relay_repo/app/.output/server/index.mjs" ]; then
	echo "verify-enroll: relay 未构建；先运行 pnpm --filter @fsdx/web build" >&2
	exit 1
fi
if [ ! -f "$plugin_repo/packages/dsh-remote/lib/enroll.js" ]; then
	echo "verify-enroll: 插件未构建；先运行 npm --prefix packages/dsh-remote run build" >&2
	exit 1
fi

note "启动 relay"
(
	cd "$relay_repo/app"
	PORT="$port" LOG_LEVEL=warn COOKIE_SECURE=false node .output/server/index.mjs
) >"$relay_log" 2>&1 &
relay_pid=$!
waited=0
while [ "$waited" -lt 40 ]; do
	curl -s -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null && break
	sleep 1
	waited=$((waited + 1))
done
[ "$waited" -lt 40 ] || { fail "relay 未就绪"; exit 1; }

note "签发一次性注册码"
code_file="$work/code.txt"
cat > "$relay_repo/app/scripts/_probe-issue.ts" <<'TS'
import { writeFileSync } from "node:fs";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { tunnelDevice } from "../src/db/schema/index.ts";
import { issueEnrollCode } from "../src/services/tunnel/tunnel-device.server.ts";
const host = process.env.PROBE_PUBLIC_HOST ?? "enroll.example";
// 清掉上次残留，使验证可重复（publicHost 有未删除唯一约束）
await db.update(tunnelDevice).set({ deletedAt: new Date(), status: "revoked" })
  .where(and(eq(tunnelDevice.publicHost, host), isNull(tunnelDevice.deletedAt)));
const issued = await issueEnrollCode({ expectedName: "enroll-probe", publicHost: host, ttlMinutes: 10 });
writeFileSync(process.argv[2] ?? "", issued.code);
process.exit(0);
TS
(
	cd "$relay_repo/app"
	PROBE_PUBLIC_HOST="$public_host" npx tsx scripts/_probe-issue.ts "$code_file" >"$work/issue.log" 2>&1
)
rm -f "$relay_repo/app/scripts/_probe-issue.ts"
if [ ! -s "$code_file" ]; then fail "签发注册码失败"; tail -10 "$work/issue.log" >&2 || true; exit 1; fi
code=$(cat "$code_file")

mkdir -p "$home"
cat > "$overlay" <<YAML
- insert:
    - id: dsh-remote
      name: '$plugin_repo/packages/dsh-remote/lib/index.js'
      config:
        relayUrl: 'ws://127.0.0.1:$port/tunnel'
        publicHost: '$public_host'
        enrollCode: '$code'
        deviceName: 'enroll-probe'
        framing: hybrid
- id: connection
  config:
    trustedHosts: ['$public_host']
YAML

# 启动一次 DSH 并等待插件日志出现
start_dsh() {
	out="$1"; err="$2"
	DSH_HOME="$home" dsh --profile web --patch "$overlay" --no-open --port 0 >"$out" 2>"$err" &
	dsh_pid=$!
	waited=0
	while [ "$waited" -lt 70 ]; do
		grep -q 'tunnel open' "$err" 2>/dev/null && return 0
		grep -qE 'enrollment failed|FAILED to observe' "$err" 2>/dev/null && return 1
		sleep 1
		waited=$((waited + 1))
	done
	return 1
}

note "① 首次启动：用注册码换取"
if start_dsh "$work/out1.log" "$work/err1.log"; then
	echo "  ok   首次启动完成换取并建立隧道"
else
	fail "首次启动未能建立隧道"
	grep 'dsh-remote' "$work/err1.log" | head -10 >&2 || true
	kill "$dsh_pid" 2>/dev/null || true
	exit 1
fi
grep -q 'enrolled as device' "$work/err1.log" \
	&& echo "  ok   日志确认「以注册码换取成功」" \
	|| fail "未看到换取成功日志"
grep -q 'credential=present' "$work/err1.log" \
	&& echo "  ok   拨号时携带了凭据" \
	|| fail "拨号时未携带凭据"

kill "$dsh_pid" 2>/dev/null || true; wait "$dsh_pid" 2>/dev/null || true; dsh_pid=""
sleep 2

note "② 重启：应复用凭据库，不再换取"
out2="$work/out2.log"; err2="$work/err2.log"
DSH_HOME="$home" dsh --profile web --patch "$overlay" --no-open --port 0 >"$out2" 2>"$err2" &
dsh_pid=$!
waited=0
while [ "$waited" -lt 70 ]; do
	grep -q 'tunnel open' "$err2" 2>/dev/null && break
	sleep 1
	waited=$((waited + 1))
done

if grep -q 'using the device key stored' "$err2"; then
	echo "  ok   重启后复用了凭据库中的密钥"
else
	fail "重启后未复用凭据库（应看到 'using the device key stored'）"
	grep 'dsh-remote' "$err2" | head -10 >&2 || true
fi
if grep -q 'enrolled as device' "$err2"; then
	fail "重启后又做了一次换取（注册码已消费，说明未读凭据库）"
else
	echo "  ok   重启后未再换取（注册码已消费，符合一次性语义）"
fi
grep -q 'tunnel open' "$err2" \
	&& echo "  ok   复用密钥后隧道仍然建立" \
	|| fail "复用密钥后隧道未建立"

kill "$dsh_pid" 2>/dev/null || true; wait "$dsh_pid" 2>/dev/null || true; dsh_pid=""

echo
if [ "$failures" -eq 0 ]; then
	echo "verify-enroll: PASS"
	exit 0
fi
echo "verify-enroll: $failures 项失败" >&2
exit 1
