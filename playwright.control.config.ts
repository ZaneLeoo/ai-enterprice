import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/control-plane",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 120_000,
  reporter: "list",
  use: { ...devices["Desktop Chrome"], trace: "retain-on-failure", actionTimeout: 10_000 },
  webServer: [
    {
      command: "pnpm --filter admin dev",
      url: "http://127.0.0.1:5173",
      reuseExistingServer: false,
    },
    { command: "pnpm --filter chat dev", url: "http://127.0.0.1:5174", reuseExistingServer: false },
  ],
});
