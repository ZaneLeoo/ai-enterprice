import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 40,
            },
            {
              name: "vendor-markdown",
              test: /node_modules[\\/](@assistant-ui[\\/]react-markdown|react-markdown|remark-|rehype-|micromark|mdast-|hast-|unist-|unified|vfile|property-information|character-entities|decode-named-character-reference)[\\/]/,
              priority: 35,
            },
            {
              name: "vendor-radix",
              test: /node_modules[\\/](radix-ui|@radix-ui|@floating-ui|react-remove-scroll|aria-hidden)/,
              priority: 30,
            },
            {
              name: "vendor-zod",
              test: /node_modules[\\/]zod[\\/]/,
              priority: 25,
            },
            {
              name: "vendor-assistant-ui",
              test: /node_modules[\\/](@assistant-ui[\\/](?!react-markdown|generative-ui)|assistant-stream|zustand)/,
              priority: 20,
            },
            {
              name: "vendor-ui",
              test: /node_modules[\\/](lucide-react|cmdk|clsx|tailwind-merge|class-variance-authority)[\\/]/,
              priority: 15,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "^/api/v1/(?!admin(?:/|$))": {
        target: process.env.EAP_API_PROXY ?? "http://127.0.0.1:8000",
        changeOrigin: false,
      },
    },
  },
});
