import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const api = fileURLToPath(new URL("../apps/api", import.meta.url));
const rag = fileURLToPath(new URL("../apps/rag", import.meta.url));
const pnpm = process.env.npm_execpath;
if (!pnpm) throw new Error("请通过 pnpm check 或 scripts/ci-check.ps1 执行检查。");

function run(command, args, cwd = root) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

for (const script of ["contracts:check", "lint", "format:check", "typecheck", "test"]) {
  run(process.execPath, [pnpm, script]);
}
run(process.execPath, [pnpm, "--filter", "@eap/desktop", "test"]);
for (const directory of [api, rag]) {
  for (const args of [
    ["ruff", "check", "."],
    ["ruff", "format", "--check", "."],
    ["pyright"],
    ["pytest"],
  ]) {
    run("uv", ["run", "--locked", ...args], directory);
  }
}
