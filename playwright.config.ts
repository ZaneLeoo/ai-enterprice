import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: "list",
  use: { trace: "retain-on-failure" },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    {
      name: "mobile",
      use: { ...devices["Desktop Chrome"], viewport: { width: 375, height: 812 } },
    },
  ],
  webServer: [
    {
      command: "pnpm --filter admin dev",
      url: "http://127.0.0.1:5173",
      reuseExistingServer: false,
    },
    {
      command: "pnpm --filter chat dev",
      url: "http://127.0.0.1:5174",
      reuseExistingServer: false,
    },
  ],
});
