export default {
  extends: ["@commitlint/config-conventional"],
  plugins: [
    {
      rules: {
        "subject-chinese": ({ subject }) => [
          Boolean(subject && /\p{Script=Han}/u.test(subject)),
          "提交说明必须包含中文",
        ],
        "scope-lowercase": ({ scope }) => [
          Boolean(scope && /^[a-z][a-z0-9-]*$/.test(scope)),
          "scope 必须为英文小写标识",
        ],
      },
    },
  ],
  rules: {
    "type-enum": [2, "always", ["feat", "fix", "chore", "refactor", "docs", "test", "ci", "perf"]],
    "scope-empty": [2, "never"],
    "scope-lowercase": [2, "always"],
    "subject-chinese": [2, "always"],
    "subject-case": [0],
    "header-max-length": [2, "always", 100],
  },
};
