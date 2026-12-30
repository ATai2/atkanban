#!/usr/bin/env node
// Deploys the local CLI compatibility entries into a WorkBuddy CLI install.
// Usage:
//   node scripts/install-cli-compat.mjs [cliPath] [--force]
// Default cliPath is the standard macOS WorkBuddy app location. Only installs
// that ship dist/codebuddy-lite-wb.mjs without the full/headless entries need it.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const defaultCli = "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy";
const args = process.argv.slice(2);
const force = args.includes("--force");
const cliPath = args.find((a) => !a.startsWith("--")) ?? defaultCli;
const distDir = join(dirname(dirname(cliPath)), "dist");
const bundle = join(distDir, "codebuddy-lite-wb.mjs");
const entries = ["codebuddy.js", "codebuddy-headless.js"];

if (!existsSync(bundle)) {
  console.log(`未找到 ${bundle}：该安装不是仅含 lite-wb 包的版本，无需写入兼容入口`);
  process.exit(0);
}

let written = 0;
for (const name of entries) {
  const target = join(distDir, name);
  if (existsSync(target) && !force) {
    console.log(`已存在，跳过：${target}`);
    continue;
  }
  const source = readFileSync(join(here, "cli-compat", name), "utf8");
  writeFileSync(target, source, "utf8");
  written += 1;
  console.log(`已写入：${target}`);
}
console.log(written === 0 ? "兼容入口已完整，无需修复" : `完成，写入 ${written} 个文件`);
