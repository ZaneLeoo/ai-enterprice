import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.venv/**",
      ".tools/**",
      ".local/**",
      ".agents/**",
      "coverage/**",
      "test-results/**",
      "playwright-report/**",
      "packages/contracts/src/generated/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["**/*.mjs", "**/*.cjs"], languageOptions: { globals: globals.node } },
  { files: ["**/*.cjs"], rules: { "@typescript-eslint/no-require-imports": "off" } },
  {
    files: ["apps/*/src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks, "react-refresh": reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["error", { allowConstantExport: true }],
    },
  },
  {
    // Registry files intentionally co-locate public components and their helpers.
    files: [
      "apps/chat/src/components/assistant-ui/**/*.tsx",
      "apps/chat/src/components/ui/sidebar.tsx",
      "apps/chat/src/components/ui/button.tsx",
      "apps/chat/src/components/ui/badge.tsx",
    ],
    rules: { "react-refresh/only-export-components": "off" },
  },
  {
    files: ["apps/chat/src/components/assistant-ui/elements/{image,tool-fallback.aui}.tsx"],
    rules: { "no-empty": ["error", { allowEmptyCatch: true }] },
  },
  {
    // Keep the registry's shallow prop memo and focus restoration behavior.
    files: ["apps/chat/src/components/assistant-ui/elements/markdown-text.tsx"],
    rules: { "react-hooks/refs": "off" },
  },
);
