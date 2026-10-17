#!/bin/sh
# 第 2a 步补充验证：relay 的浏览器 WebSocket 转发链路（/api/remote.mux）
#
# 这是唯一一条在其它脚本里都没跑过的链路，而它恰恰最容易坏、也最难从症状
# 反推：/api/remote.mux 不通时，浏览器界面只是「一直显示连接中」，既不报错
# 也不提示原因（docs/02 V7）。
#
# 覆盖：Host 三态分类 → 第 ③ 层认证 → 注册表查找 → proxyUpgrade → bindSocket
#       → 插件 UpstreamForwarder → 真实 DSH 的 101 握手
#
# 用法：sh probe/verify-step2a-mux.sh
set -eu

plugin_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
relay_repo="${RELAY_REPO:-$(CDPATH= cd -- "$plugin_repo/../dsh-plus-relay" && pwd -P)}"
work="${TMPDIR:-/tmp}/dsh-mux-$$"
port="${RELAY_PORT:-3705}"
public_host="mux.example"

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:123456@127.0.0.1:5432/dsh_plus_relay_dev}"
JWT_SECRET="${JWT_SECRET:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
export DATABASE_URL JWT_SECRET

mkdir -p "$work"
relay_log="$work/relay.log"
dsh_out="$work/dsh-out.log"
dsh_err="$work/dsh-err.log"
failures=0
note() { echo "verify-mux: $*"; }
fail() { echo "verify-mux: FAIL $*" >&2; failures=$((failures + 1)); }

cleanup() {
	for pid in "${dsh_pid:-}" "${relay_pid:-}"; do
		[ -n "$pid" ] && { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; }
	done
	# MUX_KEEP_WORK=1 保留现场，便于失败后查 relay 与 DSH 日志。
	if [ -n "${MUX_KEEP_WORK:-}" ]; then
		echo "verify-mux: 保留现场于 $work" >&2
	else
		rm -rf "$work"
	fi
}
trap cleanup EXIT INT TERM

[ -f "$relay_repo/app/.output/server/index.mjs" ] || { echo "verify-mux: relay 未构建" >&2; exit 1; }
[ -f "$plugin_repo/packages/dsh-remote/lib/enroll.js" ] || { echo "verify-mux: 插件未构建" >&2; exit 1; }

note "启动 relay"
(
	cd "$relay_repo/app"
	PORT="$port" LOG_LEVEL="${RELAY_LOG_LEVEL:-warn}" COOKIE_SECURE=false \
	RELAY_ADMIN_HOST="127.0.0.1:$port" \
	RELAY_ADMIN_ORIGIN="http://127.0.0.1:$port" \
	node .output/server/index.mjs
) >"$relay_log" 2>&1 &
relay_pid=$!
waited=0
while [ "$waited" -lt 40 ]; do
	curl -s -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null && break
	sleep 1; waited=$((waited + 1))
done
[ "$waited" -lt 40 ] || { fail "relay 未就绪"; tail -20 "$relay_log" >&2; exit 1; }

note "准备管理员与注册码"
seed="$work/seed.json"
(
	cd "$relay_repo/app"
	E2E_PUBLIC_HOST="$public_host" npx tsx scripts/e2e-seed.ts "$seed" >"$work/seed.log" 2>&1
)
[ -s "$seed" ] || { fail "准备数据失败"; tail -10 "$work/seed.log" >&2; exit 1; }
admin_cookie=$(node -e "process.stdout.write(require('$seed').adminCookie)")
enroll_code=$(node -e "process.stdout.write(require('$seed').enrollCode)")

note "注册设备（走真实端点）"
enroll_resp=$(curl -s -X POST "http://127.0.0.1:$port/api/tunnel/enroll" \
	-H 'content-type: application/json' \
	-d "{\"code\":\"$enroll_code\",\"deviceName\":\"mux-probe\"}")
device_key=$(printf '%s' "$enroll_resp" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(JSON.parse(d).deviceKey??"")}catch{process.stdout.write("")}})')
[ -n "$device_key" ] || { fail "设备注册失败：$enroll_resp"; exit 1; }

note "启动 DSH（隔离 HOME，并把公开域名加入 trustedHosts）"
home="$work/home"; mkdir -p "$home"
# 关键：DSH 的 Host/Origin 栅栏要求公开域名在 trustedHosts 里，否则
# /api 与 /api/remote.mux 一律 403（docs/02 V4）。漏配会让整个 mux 验证失败，
# 而症状看起来像「relay 转发坏了」——必须用 --patch 显式放行。
dsh_overlay="$work/dsh.yml"
cat > "$dsh_overlay" <<YAML
- id: connection
  config:
    trustedHosts: ['$public_host']
YAML
DSH_HOME="$home" dsh --profile web --patch "$dsh_overlay" --no-open --port 0 >"$dsh_out" 2>"$dsh_err" &
dsh_pid=$!
waited=0; dsh_port=""
while [ "$waited" -lt 60 ]; do
	if grep -q 'dsh web:' "$dsh_out" 2>/dev/null; then
		dsh_port=$(grep -oE '127\.0\.0\.1:[0-9]+' "$dsh_out" | head -1 | cut -d: -f2); break
	fi
	sleep 1; waited=$((waited + 1))
done
[ -n "$dsh_port" ] || { fail "DSH 未就绪"; head -20 "$dsh_err" >&2; exit 1; }
dsh_token=$(grep -oE 'token=[A-Za-z0-9_-]+' "$dsh_out" | head -1 | cut -d= -f2)
note "DSH 端口 $dsh_port"

note "运行 mux 转发验证"
E2E_DEVICE_KEY="$device_key" node "$plugin_repo/probe/probe-mux.mjs" \
	"http://127.0.0.1:$port" "$dsh_port" "$dsh_token" "$admin_cookie" "$public_host"
status=$?
[ "$status" -eq 0 ] || failures=$((failures + 1))

echo
if [ "$failures" -eq 0 ]; then
	echo "verify-mux: PASS"
	exit 0
fi
echo "verify-mux: $failures 项失败" >&2
echo "--- relay 日志尾部 ---" >&2
tail -25 "$relay_log" >&2 || true
exit 1
