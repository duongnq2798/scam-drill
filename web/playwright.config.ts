import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 4317);

// npm run e2e builds the web app, then runs these specs against scripts/e2e-server.ts: the composed server with fake telephony,
// a throwaway database seeded through the Repo (never over HTTP), and the built pages. No network, no keys, nothing paid.
export default defineConfig({
  testDir: "e2e",
  outputDir: "../test-results",
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  timeout: 30_000,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${port}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npx tsx scripts/e2e-server.ts",
    cwd: "..",
    url: `http://127.0.0.1:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: { E2E_PORT: String(port), NODE_NO_WARNINGS: "1" },
  },
});
