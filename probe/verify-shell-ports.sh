#!/bin/sh
# 静态检查：probe/*.sh 里的 shell 变量引用紧邻多字节字符时必须用 ${var}。
#
# ## 为什么需要这条
#
# bash 按字节识别变量名，因此 `$port，`（中文逗号紧跟其后）会被解析成变量名
# `port，` —— 包含多字节字符。它当然不存在，于是报：
#
#   line 78: profile_dir）: unbound variable
#
# 这个报错的**指向是错的**：看起来像「变量没定义」，真正的原因是「变量名被
# 多字节字符污染了」。而且它只在运行到那一行时才炸——如果那行在某个分支里，
# 可能测试「通过」了但实际没走到。
#
# 本项目已在两个脚本上踩过（`$relay_port，` 与 `$profile_dir）`），因此用一个
# 静态检查彻底消除：只要 `$var` 后面紧跟非 ASCII 字符，就要求写成 `${var}`。
#
# 用法：sh probe/verify-shell-ports.sh
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)

echo "verify-shell: 检查变量引用与多字节字符的邻接"

python3 - "$repo_root" <<'PY'
import glob
import re
import sys

# 变量名后紧跟非 ASCII 字符 = 会被 bash 吸进变量名。
# 这里不报「已加花括号」的情况，因为 $ 后若紧跟 { 就不匹配本正则。
PATTERN = re.compile(r"\$([A-Za-z_][A-Za-z0-9_]*)(?=[^\x00-\x7f])")

root = sys.argv[1]
problems = []
for path in sorted(glob.glob(f"{root}/probe/*.sh")):
    for lineno, line in enumerate(open(path, encoding="utf-8"), 1):
        # 注释行里的 `$var，` 是在举例说明，不参与检查（否则本文件自己会误报）。
        if line.lstrip().startswith("#"):
            continue
        # 去掉行内注释后再检查（`echo $x # 说明，` 里的逗号不是问题）
        code = line.split(" #", 1)[0]
        for match in PATTERN.finditer(code):
            name = match.group(1)
            problems.append((path, lineno, name))

if not problems:
    print("  ok   所有变量引用都安全（多字节字符前均已加花括号）")
    print("verify-shell: PASS")
    sys.exit(0)

for path, lineno, name in problems:
    print(f"  FAIL {path}:{lineno}  ${name} 后紧跟多字节字符 → 应写 ${{{name}}}", file=sys.stderr)
print(f"verify-shell: {len(problems)} 项失败", file=sys.stderr)
sys.exit(1)
PY
