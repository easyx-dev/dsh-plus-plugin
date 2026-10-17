#!/bin/sh
# 第 2b 步验证：设备管理的安全语义
#
# 认证已在 step2a 覆盖；这里验证管理动作是否真的生效：
#   ① 立即断开确实切断隧道   ② 停用后无法重连
#   ③ 吊销后消失且无法重连   ④ 权限码已注册、Server Function 都挂了 guard
#
# 需要：relay 已构建、数据库可达。使用独立数据库，不触碰其它环境。
#
# 用法：sh probe/verify-step2b-admin.sh
set -eu

plugin_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
relay_repo="${RELAY_REPO:-$(CDPATH= cd -- "$plugin_repo/../dsh-plus-relay" && pwd -P)}"
work="${TMPDIR:-/tmp}/dsh-step2b-$$"

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:123456@127.0.0.1:5432/dsh_plus_relay_dev}"
JWT_SECRET="${JWT_SECRET:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
export DATABASE_URL JWT_SECRET

mkdir -p "$work"
cleanup() { rm -rf "$work"; }
trap cleanup EXIT INT TERM

if [ ! -d "$relay_repo/app/src/tunnel" ]; then
	echo "verify-step2b: 未找到 relay 源码：$relay_repo" >&2
	exit 1
fi

seed_file="$work/device.json"
echo "verify-step2b: 创建探针设备"
(
	cd "$relay_repo/app"
	npx tsx scripts/e2e-device-seed.ts "$seed_file" >"$work/seed.log" 2>&1
)
if [ ! -s "$seed_file" ]; then
	echo "verify-step2b: 设备准备失败" >&2
	tail -20 "$work/seed.log" >&2 || true
	exit 1
fi

echo "verify-step2b: 运行管理语义检查"
(
	cd "$relay_repo/app"
	E2E_DEVICE_ID=$(node -e "process.stdout.write(require('$seed_file').id)") \
	E2E_DEVICE_KEY=$(node -e "process.stdout.write(require('$seed_file').key)") \
	E2E_PUBLIC_HOST=$(node -e "process.stdout.write(require('$seed_file').publicHost)") \
	npx tsx scripts/e2e-admin-check.ts
)
