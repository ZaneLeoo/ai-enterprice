import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "vendor-react",
              test: /node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/,
              priority: 40,
            },
            {
              name: "vendor-markdown",
              test: /node_modules[\\/](react-markdown|remark-|rehype-|micromark|mdast-|hast-|unist-|unified|vfile)[\\/]/,
              priority: 30,
            },
            {
              name: "vendor-icons",
              test: /node_modules[\\/](lucide-react|@lobehub|@ant-design[\\/]icons)/,
              priority: 25,
            },
            {
              name: "vendor-antd-rc",
              test: /node_modules[\\/](@rc-component|rc-)[\\/]/,
              priority: 20,
            },
            {
              name: "vendor-antd",
              test: /node_modules[\\/](antd|@ant-design)[\\/]/,
              priority: 15,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "/api/v1/admin": {
        target: process.env.EAP_API_PROXY ?? "http://127.0.0.1:8000",
        changeOrigin: false,
      },
    },
  },
});
