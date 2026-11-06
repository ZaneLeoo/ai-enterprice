import { execFileSync } from "node:child_process";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

const branch = git("branch", "--show-current").trim();
if (!/^(feat\/phase-\d+-[a-z0-9-]+|fix\/[a-z0-9-]+)$/.test(branch)) {
  throw new Error("请在 feat/phase-N-topic 或 fix/topic 分支提交；禁止直接向 main 添加实现。");
}

git("diff", "--cached", "--check");
const files = git("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")
  .split("\0")
  .filter(Boolean);
const forbidden = files.filter(
  (file) =>
    (/(^|\/)\.env($|\.)/.test(file) &&
      !file.endsWith("/.env.example") &&
      file !== ".env.example") ||
    /\.(pem|key)$/i.test(file) ||
    /(^|\/)(node_modules|\.venv|\.tools|\.local)\//.test(file),
);
if (forbidden.length) {
  throw new Error(`暂存区包含禁止提交的本地或敏感文件：${forbidden.join(", ")}`);
}
console.log(`分支和暂存区检查通过：${branch}，${files.length} 个文件。`);
