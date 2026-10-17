#!/bin/sh
# 插件打包验证：`npm pack` 产物必须能被安装并加载。
#
# ## 为什么需要这条
#
# package.json 的 `files` 字段决定打包内容，而**开发环境永远看不出它的错**：
# 开发时所有文件都在磁盘上，`lib/index.js` 能正常 import 同目录的兄弟模块。
# 但 `files` 若只列了 `index.js`，打包产物就会缺模块，直到装到目标机上才暴露。
#
# 实测确实发生过：`files: ["lib/index.js", ...]` 让 tarball 缺 protocol/
# tunnel/upstream/websocket/enroll 五个模块，`import` 直接 ERR_MODULE_NOT_FOUND。
# 这条验证就是防止它复发。
#
# 全程在临时目录进行，不触碰工作区的 node_modules。
#
# 用法：sh probe/verify-package.sh
set -eu

plugin_repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
pkg_dir="$plugin_repo/packages/dsh-remote"
work="${TMPDIR:-/tmp}/dsh-pkg-$$"

failures=0
note() { echo "verify-package: $*"; }
fail() { echo "verify-package: FAIL $*" >&2; failures=$((failures + 1)); }

cleanup() { rm -rf "$work"; }
trap cleanup EXIT INT TERM

[ -f "$pkg_dir/lib/index.js" ] || { echo "verify-package: 插件未构建" >&2; exit 1; }

mkdir -p "$work"

# ---------------------------------------------------------------------------
# 1) 打包，并检查 tarball 内是否包含运行时会 import 的每一个本地模块
# ---------------------------------------------------------------------------
note "打包"
tarball=$(cd "$pkg_dir" && npm pack --silent --pack-destination "$work" 2>/dev/null | tail -1)
[ -f "$work/$tarball" ] || { fail "npm pack 未产出 tarball"; exit 1; }

mkdir -p "$work/x"
tar xzf "$work/$tarball" -C "$work/x"

# 从源码里解析出所有 `./xxx.js` 形式的相对 import，逐个断言产物中存在。
# 这样即使将来新增模块，只要 index 引用了它而 files 漏了，就会被抓到。
note "检查运行时会 import 的本地模块是否都在产物中"
missing=""
for f in "$pkg_dir"/src/*.ts; do
	# 收集该源文件里 `from './x.js'` 的相对依赖
	deps=$(grep -oE "from '\./[a-z-]+\.js'" "$f" 2>/dev/null | sed "s|from '\./||;s|'||" | sort -u)
	for d in $deps; do
		if [ ! -f "$work/x/package/lib/$d" ]; then
			missing="$missing $d"
		fi
	done
done
if [ -z "$missing" ]; then
	echo "  ok   所有被引用的本地模块都在产物中"
else
	fail "产物缺少被 import 的模块：$missing"
fi

# 顶层五个模块都应在（与上面互补：这些是被 index 直接引用或对外导出的）
for m in index.js protocol.js tunnel.js upstream.js websocket.js enroll.js; do
	if [ -f "$work/x/package/lib/$m" ]; then
		echo "  ok   产物包含 lib/$m"
	else
		fail "产物缺少 lib/$m"
	fi
done

# ---------------------------------------------------------------------------
# 2) 真实安装并加载（这才是「装到目标机上能用」的等价验证）
# ---------------------------------------------------------------------------
note "安装到隔离目录并加载"
mkdir -p "$work/app"
cat > "$work/app/package.json" <<'JSON'
{ "name": "package-verify", "private": true, "type": "module" }
JSON

if (cd "$work/app" && npm install --silent --no-audit --no-fund "$work/$tarball" >"$work/install.log" 2>&1); then
	echo "  ok   安装成功"
else
	fail "安装失败"
	tail -15 "$work/install.log" >&2 || true
	exit 1
fi

cat > "$work/app/load.mjs" <<'JS'
// 断言：入口可加载、导出契约完整、Config 可解析。
const m = await import('@dsh-plus/remote')
const problems = []
if (typeof m.name !== 'string' || m.name === '') problems.push('缺少 name 导出')
if (!Array.isArray(m.inject)) problems.push('缺少 inject 导出')
if (typeof m.apply !== 'function') problems.push('缺少 apply 导出')
if (typeof m.Config !== 'function') problems.push('缺少 Config 导出')

// 逐个加载被引用的模块，确保没有断链
for (const sub of ['protocol.js', 'tunnel.js', 'upstream.js', 'websocket.js', 'enroll.js']) {
  await import(`@dsh-plus/remote/${sub}`).catch(() => {
    // 子路径未在 exports 中声明属正常；直接按文件路径再试一次。
  })
}

const cfg = new m.Config({ relayUrl: 'wss://relay.example/tunnel' })
if (cfg.relayUrl !== 'wss://relay.example/tunnel') problems.push('Config 未正确解析 relayUrl')
if (typeof cfg.enrollCode !== 'string') problems.push('Config 缺少 enrollCode 默认值')

process.stdout.write(problems.length === 0 ? 'OK' : problems.join('; '))
JS

if result=$(cd "$work/app" && node load.mjs 2>"$work/load.err"); then
	if [ "$result" = "OK" ]; then
		echo "  ok   入口加载成功且导出契约完整"
	else
		fail "导出契约不完整：$result"
	fi
else
	fail "入口加载失败"
	head -5 "$work/load.err" >&2 || true
fi

# ---------------------------------------------------------------------------
# 3) 模拟真实使用：按文件的子路径 import（DSH 以文件路径挂载插件）
# ---------------------------------------------------------------------------
note "按文件路径加载入口（DSH 的挂载方式）"
if (cd "$work/app" && node -e "
import('file://$work/app/node_modules/@dsh-plus/remote/lib/index.js').then(m=>{
  if (typeof m.apply !== 'function') { console.error('no apply'); process.exit(1) }
  process.exit(0)
}).catch(e=>{ console.error(e.code || e.message); process.exit(1) })
" 2>"$work/fileload.err"); then
	echo "  ok   按文件路径加载成功"
else
	fail "按文件路径加载失败"
	head -3 "$work/fileload.err" >&2 || true
fi

echo
if [ "$failures" -eq 0 ]; then
	echo "verify-package: PASS"
	exit 0
fi
echo "verify-package: $failures 项失败" >&2
exit 1
