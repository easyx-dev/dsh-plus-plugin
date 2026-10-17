#!/bin/sh
# 第 2c 步验证：传输安全与 Host 分类
#
# 覆盖四件事：
#   ① 强制 HTTPS：配置 RELAY_PUBLIC_ORIGIN 后，明文访问被 301/308 重定向
#   ② 健康检查永不重定向（否则 Docker HEALTHCHECK 会假故障）
#   ③ Host 分类：管理域名放行、未知域名不泄露管理 UI、隧道域名走隧道
#   ④ 「已注册但离线」给 503，「根本不是本 relay 的域名」给 404
#
# 需要：relay 已构建、数据库可达、专用库。
#
# 用法：sh probe/verify-step2c-hardening.sh
set -eu

plugin_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
relay_repo="${RELAY_REPO:-$(CDPATH= cd -- "$plugin_repo/../dsh-plus-relay" && pwd -P)}"
work="${TMPDIR:-/tmp}/dsh-step2c-$$"
port="${RELAY_PORT:-3605}"
admin_host="relay.example.com"
tunnel_host="dev.example.com"
unknown_host="random.example"

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:123456@127.0.0.1:5432/dsh_plus_relay_dev}"
JWT_SECRET="${JWT_SECRET:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
export DATABASE_URL JWT_SECRET

mkdir -p "$work"
relay_log="$work/relay.log"
failures=0
note() { echo "verify-step2c: $*"; }
fail() { echo "verify-step2c: FAIL $*" >&2; failures=$((failures + 1)); }

cleanup() {
	if [ -n "${relay_pid:-}" ]; then kill "$relay_pid" 2>/dev/null || true; wait "$relay_pid" 2>/dev/null || true; fi
	rm -rf "$work"
}
trap cleanup EXIT INT TERM

if [ ! -f "$relay_repo/app/.output/server/index.mjs" ]; then
	echo "verify-step2c: relay 未构建；先运行 pnpm --filter @fsdx/web build" >&2
	exit 1
fi

# 注册一台隧道域名下的设备（但不启动隧道），用于验证「已注册但离线 → 503」。
note "准备设备数据"
cat > "$work/reg.ts" <<'TS'
import { issueEnrollCode, enrollDevice } from "../src/services/tunnel/tunnel-device.server.ts";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../src/db/index.ts";
import { tunnelDevice } from "../src/db/schema/index.ts";
const host = process.env.PROBE_PUBLIC_HOST ?? "dev.example.com";
// 清掉上次残留，使验证可重复（publicHost 有未删除唯一约束）
await db.update(tunnelDevice).set({ deletedAt: new Date(), status: "revoked" })
  .where(and(eq(tunnelDevice.publicHost, host), isNull(tunnelDevice.deletedAt)));
const c = await issueEnrollCode({ expectedName: "step2c-offline", publicHost: host, ttlMinutes: 5 });
const d = await enrollDevice({ code: c.code });
if (d === undefined) throw new Error("设备注册失败");
process.exit(0);
TS
cp "$work/reg.ts" "$relay_repo/app/scripts/_probe-reg.ts"
(
	cd "$relay_repo/app"
	PROBE_PUBLIC_HOST="$tunnel_host" npx tsx scripts/_probe-reg.ts >"$work/reg.log" 2>&1
)
rm -f "$relay_repo/app/scripts/_probe-reg.ts"
if ! grep -q "设备注册成功" "$work/reg.log" 2>/dev/null && [ ! -s "$work/reg.log" ]; then
	note "(注册日志为空，继续)"
fi

# 取一个管理员 Cookie，用于「已登录」分支。
note "生成管理员 Cookie"
seed="$work/seed.json"
(
	cd "$relay_repo/app"
	npx tsx scripts/e2e-seed.ts "$seed" >"$work/seed.log" 2>&1
)
cookie=$(node -e "process.stdout.write(require('$seed').adminCookie)")

note "启动 relay（强制 HTTPS）"
(
	cd "$relay_repo/app"
	PORT="$port" LOG_LEVEL=warn COOKIE_SECURE=false \
	RELAY_ADMIN_HOST="$admin_host" \
	RELAY_ADMIN_ORIGIN="https://$admin_host" \
	RELAY_PUBLIC_ORIGIN="https://$admin_host" \
	node .output/server/index.mjs
) >"$relay_log" 2>&1 &
relay_pid=$!

waited=0
while [ "$waited" -lt 40 ]; do
	if curl -s -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null; then break; fi
	sleep 1
	waited=$((waited + 1))
done
if [ "$waited" -ge 40 ]; then
	fail "relay 未就绪"
	tail -20 "$relay_log" >&2 || true
	exit 1
fi

# 带 Host 与 x-forwarded-proto 的请求助手
req() {
	# $1=host $2=xfp $3=cookie $4=path
	if [ -n "$3" ]; then
		curl -s -o /dev/null -w '%{http_code}' \
			-H "Host: $1" -H "x-forwarded-proto: $2" -H "Cookie: $3" \
			"http://127.0.0.1:$port$4"
	else
		curl -s -o /dev/null -w '%{http_code}' \
			-H "Host: $1" -H "x-forwarded-proto: $2" \
			"http://127.0.0.1:$port$4"
	fi
}
expect() {
	# $1=期望码 $2=实际码 $3=说明
	if [ "$1" = "$2" ]; then
		echo "  ok   $3 ($2)"
	else
		fail "$3（期望 $1，实际 $2）"
	fi
}

note "① 强制 HTTPS"
expect 301 "$(req "$admin_host" http "" /)" "明文访问管理域名被 301 重定向"
expect 301 "$(req "$tunnel_host" http "" /)" "明文访问隧道域名被 301 重定向"

note "② 健康检查豁免"
expect 200 "$(req relay.local http "" /health)" "健康检查即使明文也放行"

note "③ Host 分类"
expect 200 "$(req "$admin_host" https "" /health)" "管理域名正常服务"
expect 302 "$(req "$unknown_host" https "" /)" "未登录访问未知域名被重定向（不泄露管理 UI）"
expect 404 "$(req "$unknown_host" https "$cookie" /)" "已登录访问未知域名得到 404"
expect 302 "$(req "$tunnel_host" https "" /)" "未登录访问隧道域名被重定向到登录"

note "④ 隧道离线语义"
expect 503 "$(req "$tunnel_host" https "$cookie" /)" "已注册但离线得到 503"
expect 404 "$(req "$unknown_host" https "$cookie" /)" "未注册域名得到 404"

echo
if [ "$failures" -eq 0 ]; then
	echo "verify-step2c: PASS"
	exit 0
fi
echo "verify-step2c: $failures 项失败" >&2
echo "--- relay 日志尾部 ---" >&2
tail -25 "$relay_log" >&2 || true
exit 1
