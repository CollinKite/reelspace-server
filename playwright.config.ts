import { defineConfig } from "@playwright/test"

const webkit = process.env.REELSPACE_WEBKIT === "1"
export default defineConfig({
  testDir: "tests/browser",
  testMatch: "**/*.spec.ts",
  outputDir: "test-results",
  timeout: 45_000,
  expect: { timeout: 8_000 },
  workers: 2,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: "http://127.0.0.1:3420",
    browserName: webkit ? "webkit" : "chromium",
    channel: webkit ? undefined : "chrome",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    viewport: { width: 1380, height: 960 },
    colorScheme: "dark",
    reducedMotion: "reduce",
    locale: "en-US",
  },
  webServer: [
    {
      command: "npm run start -- -p 3420",
      env: {
        DATABASE_PATH: ":memory:",
        REELSPACE_MODE: "demo",
        APP_ORIGIN: "http://127.0.0.1:3420",
        NEXT_TELEMETRY_DISABLED: "1",
      },
      url: "http://127.0.0.1:3420/api/health",
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command: "NODE_ENV=production tsx tests/browser/fixture-server.ts",
      url: "http://127.0.0.1:3421/api/health",
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command: "NODE_ENV=production INVENTORY_FIXTURE=1 tsx tests/browser/fixture-server.ts",
      url: "http://127.0.0.1:3425/api/health",
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command:
        "NODE_ENV=production INVENTORY_FIXTURE=1 SEASON_FIXTURE=1 INVENTORY_PORT=3428 tsx tests/browser/fixture-server.ts",
      url: "http://127.0.0.1:3428/api/health",
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command:
        "NODE_ENV=production INVENTORY_FIXTURE=1 RECOVERY_FIXTURE=1 INVENTORY_PORT=3432 tsx tests/browser/fixture-server.ts",
      url: "http://127.0.0.1:3432/api/health",
      reuseExistingServer: false,
      timeout: 90_000,
    },
    {
      command: "NODE_ENV=production DIRECT_FIXTURE=1 tsx tests/browser/fixture-server.ts",
      url: "http://127.0.0.1:3423/api/health",
      reuseExistingServer: false,
      timeout: 90_000,
    },
  ],
})
