import { defineConfig, devices } from "@playwright/test";
import { pilotTarget } from "./tests/e2e/pilot/target";

// Restricted to the CI pilot app (3107) or a local preview slot; see tests/e2e/pilot/target.ts.
const { baseURL } = pilotTarget();
export default defineConfig({
  testDir: "./tests/e2e/pilot",
  testMatch: "**/*.spec.ts",
  fullyParallel: false, workers: 1, retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  globalSetup: "./tests/e2e/infra/version-check.ts",
  outputDir: "test-results/pilot",
  reporter: [["list"], ["html", { outputFolder: "playwright-report/pilot", open: "never" }]],
  use: { baseURL, ...devices["Desktop Chrome"], screenshot: "only-on-failure", trace: "retain-on-failure", video: "retain-on-failure" },
});
