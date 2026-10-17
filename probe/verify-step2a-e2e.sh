#!/bin/sh
# 第 2a 步端到端验证：插件 ↔ relay ↔ 浏览器
#
# 覆盖前六种验证都到不了的一环：relay 自己的三层认证。
#  ① 注册码换取设备密钥   ② 设备密钥认证隧道   ③ 浏览器访问必须通过 relay 登录
#
# 需要：
#   - relay 已构建（pnpm --filter @fsdx/web build）
#   - 数据库可达（DATABASE_URL）
#   - dsh CLI 在 PATH 中
#
# 全程使用隔离的 DSH_HOME，且 relay 使用独立数据库，不触碰任何现有环境。
#
# 用法：sh probe/verify-step2a-e2e.sh
set -eu

plugin_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
relay_repo="${RELAY_REPO:-$(CDPATH= cd -- "$plugin_repo/../dsh-plus-relay" && pwd -P)}"
work="${TMPDIR:-/tmp}/dsh-step2a-$$"
relay_port="${RELAY_PORT:-3500}"
public_host="${E2E_PUBLIC_HOST:-dev.example}"
admin_host="127.0.0.1:${relay_port}"

# 与被测 relay 共用同一份配置；数据库为专用库，与其它项目隔离。
DATABASE_URL="${DATABASE_URL:-postgresql://postgres:123456@127.0.0.1:5432/dsh_plus_relay_dev}"
JWT_SECRET="${JWT_SECRET:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
export DATABASE_URL JWT_SECRET

mkdir -p "$work"
dsh_home="$work/dsh-home"
mkdir -p "$dsh_home"

relay_log="$work/relay.log"
dsh_log_out="$work/dsh-out.log"
dsh_log_err="$work/dsh-err.log"

failures=0
note() { echo "verify-step2a: $*"; }
fail() { echo "verify-step2a: FAIL $*" >&2; failures=$((failures + 1)); }

cleanup() {
	if [ -n "${dsh_pid:-}" ]; then kill "$dsh_pid" 2>/dev/null || true; wait "$dsh_pid" 2>/dev/null || true; fi
	if [ -n "${relay_pid:-}" ]; then kill "$relay_pid" 2>/dev/null || true; wait "$relay_pid" 2>/dev/null || true; fi
	rm -rf "$work"
}
trap cleanup EXIT INT TERM

if [ ! -f "$relay_repo/app/.output/server/index.mjs" ]; then
	echo "verify-step2a: relay 未构建。先运行：" >&2
	echo "  pnpm --filter @fsdx/web build   （在 $relay_repo 下）" >&2
	exit 1
fi

# ---------------------------------------------------------------------------
# 1) 启动 relay
# ---------------------------------------------------------------------------
note "启动 relay（端口 ${relay_port}，公开 authority ${public_host}）"
(
	cd "$relay_repo/app"
	PORT="$relay_port" \
	LOG_LEVEL=warn \
	COOKIE_SECURE=false \
	TUNNEL_COOKIE_DOMAIN="${TUNNEL_COOKIE_DOMAIN:-}" \
	RELAY_ADMIN_HOST="$admin_host" \
	RELAY_ADMIN_ORIGIN="http://$admin_host" \
	node .output/server/index.mjs
) >"$relay_log" 2>&1 &
relay_pid=$!

waited=0
while [ "$waited" -lt 40 ]; do
	if curl -s -o /dev/null "http://$admin_host/health" 2>/dev/null; then break; fi
	sleep 1
	waited=$((waited + 1))
done
if [ "$waited" -ge 40 ]; then
	fail "relay 未在 40s 内就绪"
	head -20 "$relay_log" >&2 || true
	exit 1
fi
note "relay 已就绪"

# ---------------------------------------------------------------------------
# 2) 启动 DSH（隔离 HOME，随机端口）
# ---------------------------------------------------------------------------
note "启动 DSH"
DSH_HOME="$dsh_home" dsh --profile web --no-open --port 0 >"$dsh_log_out" 2>"$dsh_log_err" &
dsh_pid=$!

waited=0
dsh_port=""
while [ "$waited" -lt 60 ]; do
	if grep -q 'dsh web:' "$dsh_log_out" 2>/dev/null; then
		dsh_port=$(grep -oE '127\.0\.0\.1:[0-9]+' "$dsh_log_out" | head -1 | cut -d: -f2)
		break
	fi
	sleep 1
	waited=$((waited + 1))
done
if [ -z "$dsh_port" ]; then
	fail "DSH 未在 60s 内就绪"
	head -20 "$dsh_log_err" >&2 || true
	exit 1
fi
dsh_token=$(grep -oE 'token=[A-Za-z0-9_-]+' "$dsh_log_out" | head -1 | cut -d= -f2)
note "DSH 已就绪：port=$dsh_port"

# ---------------------------------------------------------------------------
# 3) 准备数据：root 管理员 + 注册码
# ---------------------------------------------------------------------------
note "创建管理员与注册码"
seed_file="$work/seed.json"
(
	cd "$relay_repo/app"
	npx tsx scripts/e2e-seed.ts "$seed_file" >"$work/seed.log" 2>&1
)
if [ ! -s "$seed_file" ]; then
	fail "准备数据失败"
	tail -20 "$work/seed.log" >&2 || true
	exit 1
fi

admin_cookie=$(node -e "process.stdout.write(require('$seed_file').adminCookie)")
enroll_code=$(node -e "process.stdout.write(require('$seed_file').enrollCode)")
note "管理员与注册码已就绪"

# ---------------------------------------------------------------------------
# 4) 注册设备（走真实 HTTP 端点，验证第 ① 层）
# ---------------------------------------------------------------------------
note "通过 /api/tunnel/enroll 注册设备"
enroll_response=$(curl -s -X POST "http://$admin_host/api/tunnel/enroll" \
	-H 'content-type: application/json' \
	-d "{\"code\":\"$enroll_code\",\"deviceName\":\"ignored\",\"platform\":\"darwin\",\"dshVersion\":\"test\"}")

device_key=$(printf '%s' "$enroll_response" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(JSON.parse(d).deviceKey??"")}catch{process.stdout.write("")}})')
if [ -z "$device_key" ]; then
	fail "设备注册失败：$enroll_response"
	exit 1
fi
note "设备注册成功"

# 注册码必须一次性：同一个码再注册一次应当失败。
second=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://$admin_host/api/tunnel/enroll" \
	-H 'content-type: application/json' -d "{\"code\":\"$enroll_code\"}")
if [ "$second" = "401" ]; then
	note "  ok   注册码一次性（重复使用被拒 401）"
else
	fail "注册码被重复使用（期望 401，实际 ${second}）"
fi

# ---------------------------------------------------------------------------
# 5) 跑端到端检查
# ---------------------------------------------------------------------------
note "运行端到端检查"
# 插件的 dialTunnel 走 Node 全局 WebSocket；探针需要 relay 的 URL 与 authority。
RELAY_URL="http://$admin_host" \
E2E_DEVICE_KEY="$device_key" \
node "$plugin_repo/probe/probe-e2e.mjs" \
	"http://$admin_host" "$dsh_port" "$dsh_token" "$admin_cookie" "$public_host"
probe_status=$?
if [ "$probe_status" -ne 0 ]; then failures=$((failures + 1)); fi

echo
if [ "$failures" -eq 0 ]; then
	echo "verify-step2a: PASS"
	exit 0
fi
echo "verify-step2a: $failures 项失败" >&2
echo "--- relay 日志尾部 ---" >&2
tail -30 "$relay_log" >&2 || true
exit 1
