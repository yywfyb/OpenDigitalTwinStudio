#!/usr/bin/env node
// 一次性代码迁移：把验证脚本里的 Windows 绝对路径与 Chrome 路径改为可移植写法
//   - 'D:/digital-twin-mvp...' → REPO_ROOT + '/...'（REPO_ROOT 由脚本自身位置推导）
//   - `D:/digital-twin-mvp/...` → `${REPO_ROOT}/...`
//   - Chrome 可执行文件路径 → process.env.CHROME_PATH || 默认 Windows 路径
// 目的：让 tools/verify/*.mjs 能在 Linux CI（GitHub Actions）上运行
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), 'verify');
const files = fs.readdirSync(DIR).filter((f) => f.startsWith('verify-') && f.endsWith('.mjs'));
let changed = 0;

for (const file of files) {
  const full = path.join(DIR, file);
  let src = fs.readFileSync(full, 'utf8');
  const before = src;

  // 1) 路径常量
  if (src.includes('D:/digital-twin-mvp')) {
    src = src.replace(/`D:\/digital-twin-mvp/g, '`${REPO_ROOT}');
    src = src.replace(/'D:\/digital-twin-mvp\//g, "REPO_ROOT + '/");
    src = src.replace(/'D:\/digital-twin-mvp'/g, 'REPO_ROOT');

    // 补齐 import
    if (!/import path from 'node:path';/.test(src)) {
      src = src.replace(/^(import .*\n)/m, "$1import path from 'node:path';\n");
    }
    if (!/import \{ fileURLToPath \} from 'node:url';/.test(src)) {
      src = src.replace(/^(import .*\n)/m, "$1import { fileURLToPath } from 'node:url';\n");
    }
    // 插入 REPO_ROOT 定义（放在最后一条 import 之后）
    const imports = [...src.matchAll(/^import .*;$/gm)];
    const last = imports[imports.length - 1];
    const pos = last ? last.index + last[0].length : 0;
    const def = "\n\n// 仓库根目录（由脚本自身位置推导，兼容 Windows / Linux CI）\nconst REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');";
    src = src.slice(0, pos) + def + src.slice(pos);
  }

  // 2) Chrome 路径
  if (src.includes("'C:/Program Files/Google/Chrome/Application/chrome.exe'") && !/const CHROME =/.test(src)) {
    src = src.replace(/'C:\/Program Files\/Google\/Chrome\/Application\/chrome\.exe'/g, 'CHROME');
    const imports = [...src.matchAll(/^import .*;$/gm)];
    const last = imports[imports.length - 1];
    const pos = last ? last.index + last[0].length : 0;
    const def = "\n\n// Chrome 可执行文件：CI 或非默认安装路径可用 CHROME_PATH 覆盖\nconst CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';";
    src = src.slice(0, pos) + def + src.slice(pos);
  }

  if (src !== before) {
    fs.writeFileSync(full, src, 'utf8');
    changed++;
    console.log('改写', file);
  }
}
console.log(`共改写 ${changed} 个文件`);
