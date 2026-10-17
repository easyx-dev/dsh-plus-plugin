#!/bin/sh
# 部署形态验证：插件**按包名**从 profile 目录装载。
#
# ## 为什么单独验证这条
#
# 其它脚本都用「绝对文件路径」挂载插件，这条路径很宽容：文件在就行。
# 而生产部署（docs/08）用的是**按包名**装载，它的解析规则完全不同：
#
#   DSH 的解析根是 $DSH_HOME/profiles/<profile>/，**不是**执行 dsh 时的 cwd。
#
# 实测把包安装到别处（哪怕 cwd 就在那个项目里）会得到：
#
#   failed to import: Error [ERR_MODULE_NOT_FOUND]:
#   Cannot find package '@dsh-plus/remote'
#   imported from <DSH_HOME>/profiles/web/
#
# 这类失败只在真实部署时出现——本机开发用文件路径永远不会踩到。因此必须有
# 一条测试覆盖「装进 profile 目录 → 按包名装载 → 隧道真的连上」。
#
# 顺带验证打包产物的完整性：安装来源是 `npm pack` 的 tarball，而不是源码目录，
# 所以 files 字段漏列模块会在这里暴露。
#
# 用法：sh probe/verify-deploy-byname.sh
set -eu

plugin_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
pkg_dir="$plugin_repo/packages/dsh-remote"
relay_repo="${RELAY_REPO:-$(CDPATH= cd -- "$plugin_repo/../dsh-plus-relay" && pwd -P)}"
work="${TMPDIR:-/tmp}/dsh-byname-$$"
port="${RELAY_PORT:-3803}"
public_host="byname.example"

DATABASE_URL="${DATABASE_URL:-postgresql://postgres:123456@127.0.0.1:5432/dsh_plus_relay_dev}"
JWT_SECRET="${JWT_SECRET:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
export DATABASE_URL JWT_SECRET

mkdir -p "$work"
failures=0
note() { echo "verify-byname: $*"; }
fail() { echo "verify-byname: FAIL $*" >&2; failures=$((failures + 1)); }

cleanup() {
	for pid in "${dsh_pid:-}" "${relay_pid:-}"; do
		[ -n "$pid" ] && { kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; }
	done
	rm -rf "$work"
}
trap cleanup EXIT INT TERM

[ -f "$pkg_dir/lib/index.js" ] || { echo "verify-byname: 插件未构建" >&2; exit 1; }
[ -f "$relay_repo/app/.output/server/index.mjs" ] || { echo "verify-byname: relay 未构建" >&2; exit 1; }

# ---------------------------------------------------------------------------
# 全程只读地初始化一个隔离 DSH_HOME：让 DSH 自己造出 profile 目录结构，
# 我们再往那个目录里装包。这样不依赖 DSH 内部布局的硬编码假设。
# ---------------------------------------------------------------------------
note "初始化隔离 DSH_HOME（由 DSH 自己生成 profile 结构）"
home="$work/home"
mkdir -p "$home"

DSH_HOME="$home" dsh --profile web --no-open --port 0 >"$work/init-out.log" 2>"$work/init-err.log" &
init_pid=$!
waited=0
while [ "$waited" -lt 40 ]; do
	[ -f "$home/profiles/web/package.json" ] && break
	sleep 1
	waited=$((waited + 1))
done
kill "$init_pid" 2>/dev/null || true
wait "$init_pid" 2>/dev/null || true

profile_dir="$home/profiles/web"
if [ ! -f "$profile_dir/package.json" ]; then
	fail "DSH 未生成 profile 目录：$profile_dir"
	head -10 "$work/init-err.log" >&2 || true
	exit 1
fi
echo "  ok   profile 目录已生成（${profile_dir}）"

# ---------------------------------------------------------------------------
# 打包并装进 profile 目录
# ---------------------------------------------------------------------------
note "打包插件并安装进 profile 目录"
tarball=$(cd "$pkg_dir" && npm pack --silent --pack-destination "$work" 2>/dev/null | tail -1)
[ -f "$work/$tarball" ] || { fail "npm pack 失败"; exit 1; }
echo "  ok   打包产出 $tarball"

if (cd "$profile_dir" && pnpm add "file:$work/$tarball" >"$work/add.log" 2>&1); then
	echo "  ok   已装进 profile 目录"
else
	fail "pnpm add 失败"
	tail -10 "$work/add.log" >&2 || true
	exit 1
fi

if [ -f "$profile_dir/node_modules/@dsh-plus/remote/lib/index.js" ]; then
	echo "  ok   包出现在 profile 的 node_modules 下"
else
	fail "包未出现在 profile 的 node_modules 下"
fi

# 断言打包产物含全部运行期模块（否则按包名装载会缺文件）
missing=""
for m in index.js protocol.js tunnel.js upstream.js websocket.js enroll.js; do
	[ -f "$profile_dir/node_modules/@dsh-plus/remote/lib/$m" ] || missing="$missing $m"
done
[ -z "$missing" ] && echo "  ok   安装后的包含全部运行期模块" || fail "安装后的包缺少:$missing"

# ---------------------------------------------------------------------------
# 起 relay，签发注册码，然后按包名装载
# ---------------------------------------------------------------------------
note "启动 relay 并签发注册码"
# 端口若被占用，relay 会绑定失败，而插件表现为「一直重连」——看起来像插件
# 的问题（实测踩过：遗留的 relay 进程占用端口，导致本条被误判为失败）。
# 因此先显式检查，让失败原因一目了然。
if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
	fail "端口 $port 已被占用；请先停掉它（遗留的 relay 进程？）"
	lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | tail -2 >&2 || true
	exit 1
fi
(
	cd "$relay_repo/app"
	PORT="$port" LOG_LEVEL=warn COOKIE_SECURE=false \
	RELAY_ADMIN_HOST="127.0.0.1:$port" RELAY_ADMIN_ORIGIN="http://127.0.0.1:$port" \
	node .output/server/index.mjs
) >"$work/relay.log" 2>&1 &
relay_pid=$!
waited=0
while [ "$waited" -lt 40 ]; do
	curl -s -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null && break
	sleep 1; waited=$((waited + 1))
done
[ "$waited" -lt 40 ] || { fail "relay 未就绪"; exit 1; }

seed="$work/seed.json"
(
	cd "$relay_repo/app"
	E2E_PUBLIC_HOST="$public_host" npx tsx scripts/e2e-seed.ts "$seed" >"$work/seed.log" 2>&1
)
[ -s "$seed" ] || { fail "准备注册码失败"; tail -10 "$work/seed.log" >&2 || true; exit 1; }
code=$(node -e "process.stdout.write(require('$seed').enrollCode)")

overlay="$work/overlay.yml"
cat > "$overlay" <<YAML
- insert:
    - id: dsh-remote
      name: '@dsh-plus/remote'
      config:
        relayUrl: 'ws://127.0.0.1:$port/tunnel'
        publicHost: '$public_host'
        enrollCode: '$code'
        deviceName: 'byname-probe'
- id: connection
  config:
    trustedHosts: ['$public_host']
YAML

note "按包名装载（在无关的 cwd 下执行，验证不依赖 cwd）"
# 故意在 /tmp 下执行：解析必须发生在 profile 目录，而不是 cwd。
(cd "$work" && DSH_HOME="$home" dsh --profile web --patch "$overlay" --no-open --port 0) \
	>"$work/out.log" 2>"$work/err.log" &
dsh_pid=$!
waited=0
while [ "$waited" -lt 70 ]; do
	grep -q 'tunnel open' "$work/err.log" 2>/dev/null && break
	grep -qiE 'failed to import|ERR_MODULE_NOT_FOUND' "$work/err.log" 2>/dev/null && break
	sleep 1; waited=$((waited + 1))
done

if grep -qiE 'failed to import|ERR_MODULE_NOT_FOUND' "$work/err.log"; then
	fail "按包名装载失败（解析根不是 cwd，包必须装在 profile 目录）"
	grep -iE 'failed to import|ERR_MODULE_NOT_FOUND' "$work/err.log" | head -3 >&2 || true
else
	echo "  ok   按包名装载成功（未出现解析错误）"
fi

if grep -q 'tunnel open' "$work/err.log"; then
	echo "  ok   隧道建立（装包后真的能跑）"
else
	fail "隧道未建立"
	grep 'dsh-remote' "$work/err.log" | head -8 >&2 || true
fi
grep -q 'enrolled as device' "$work/err.log" \
	&& echo "  ok   注册码换取成功" \
	|| fail "未完成注册"

kill "$dsh_pid" 2>/dev/null || true; wait "$dsh_pid" 2>/dev/null || true; dsh_pid=""

echo
if [ "$failures" -eq 0 ]; then
	echo "verify-byname: PASS"
	exit 0
fi
echo "verify-byname: $failures 项失败" >&2
echo "--- DSH stderr 尾部 ---" >&2
tail -15 "$work/err.log" >&2 || true
exit 1
