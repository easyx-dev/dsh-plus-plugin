#!/bin/sh
# 协议同步验证：插件与 relay 的 `protocol.ts` 必须保持语义一致。
#
# ## 为什么需要这条
#
# 这两份 `protocol.ts` 是**同一个线协议的两次实现**（插件侧与 relay 侧）。
# 它们必须同时改，否则会出现最难查的一类故障：
#
#   - 一侧新增帧类型，另一侧不认识 → 帧被静默忽略（「请求能过但响应体空的」）
#   - 一侧改了帧头布局 → 两侧对同一段字节的解释不同 → 解析出垃圾
#
# 而这类问题**不会在编译期报错**（两份代码各自都能编译通过），也不会在单侧
# 测试中暴露。它只在真实联调时出现，且症状指向错误的方向。
#
# ## 比较方式
#
# 两份文件的差异中，**格式差异是预期的**：插件用 2 空格 + 单引号 + 无分号，
# relay 用 biome 的 tab + 双引号 + 分号。因此不能直接 diff 文本。
#
# 这里把源码归一化成 token 流后比较：去注释、去空白、去分号、去引号、
# 去尾逗号，并把 `["x"]` 折成 `.x`（biome 的 useLiteralKeys 会做这个改写，
# 语义相同）。归一化后应当逐字节相等。
#
# 用法：sh probe/verify-protocol-sync.sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
plugin_protocol="$repo_root/packages/dsh-remote/src/protocol.ts"
relay_protocol="${RELAY_REPO:-$repo_root/../dsh-plus-relay}/app/src/tunnel/protocol.ts"

echo "verify-protocol: 比较两份线协议实现"
echo "  plugin: $plugin_protocol"
echo "  relay : $relay_protocol"

if [ ! -f "$plugin_protocol" ]; then
	echo "verify-protocol: FAIL 找不到插件侧 protocol.ts" >&2
	exit 1
fi
if [ ! -f "$relay_protocol" ]; then
	echo "verify-protocol: 跳过（relay 仓不存在：${relay_protocol}）"
	echo "verify-protocol: PASS (skipped)"
	exit 0
fi

node - "$plugin_protocol" "$relay_protocol" <<'JS'
import { readFileSync } from "node:fs";

/**
 * 归一化成 token 流：抹平格式差异，保留语义差异。
 * @param {string} path
 * @returns {string}
 */
function normalize(path) {
	return readFileSync(path, "utf8")
		.replace(/\r/g, "")
		.replace(/\/\*[\s\S]*?\*\//g, "") // 块注释
		.replace(/\/\/[^\n]*/g, "") // 行注释
		.replace(/\s+/g, "") // 全部空白（含缩进风格差异）
		.replace(/;/g, "") // ASI 分号差异
		.replace(/,([)\]}])/g, "$1") // 尾逗号（对象与数组都要覆盖）
		.replace(/["']([^"']*)["']/g, "$1") // 引号风格
		.replace(/\[\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\]/g, ".$1"); // ["x"] -> .x
}

const [pluginPath, relayPath] = process.argv.slice(2);
const a = normalize(pluginPath);
const b = normalize(relayPath);

if (a === b) {
	console.log(`  ok   两份实现语义一致（归一化后各 ${String(a.length)} 字符）`);
	// 与其它验证脚本统一：成功时末尾必须有 PASS 行（巡检脚本按此判定）。
	console.log("verify-protocol: PASS");
	process.exit(0);
}

let i = 0;
while (i < Math.min(a.length, b.length) && a[i] === b[i]) i += 1;
console.error("verify-protocol: FAIL 两份线协议实现已漂移");
console.error(`  归一化长度：plugin=${String(a.length)} relay=${String(b.length)}`);
console.error(`  首个差异位置：${String(i)}`);
console.error(`  plugin: ...${a.slice(Math.max(0, i - 60), i + 80)}`);
console.error(`  relay : ...${b.slice(Math.max(0, i - 60), i + 80)}`);
console.error("");
console.error("  线协议必须两侧同时修改；请把改动同步到另一份实现。");
process.exit(1);
JS
