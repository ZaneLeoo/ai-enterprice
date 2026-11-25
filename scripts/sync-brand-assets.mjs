import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = fileURLToPath(new URL("./sync_brand_assets.py", import.meta.url));
const args = ["run", "--locked", "--offline", "--project", "apps/api", "python", script];
if (process.argv.includes("--check")) {
  args.push("--check");
}

const result = spawnSync("uv", args, {
  cwd: root,
  env: { ...process.env, PYTHONUTF8: "1" },
  stdio: "inherit",
  shell: false,
});

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
