import { defineConfig, devices } from "@playwright/test";

// Only the CI pilot app (3107) or a local preview slot (3110, 3120). Every spec also checks the paired
// database and mock AI through tests/e2e/pilot/target.ts. Keep this file free of imports from tests/:
// the Docker build type-checks it without the tests directory.
const baseURL = process.env.PILOT_BASE_URL || "http://127.0.0.1:3107";
const url = new URL(baseURL);
if (!["127.0.0.1", "localhost"].includes(url.hostname) || !["3107", "3110", "3120"].includes(url.port)) {
  throw new Error("Pilot tests only target the CI pilot app (3107) or a local preview slot (3110, 3120)");
}
export default defineConfig({
  testDir: "./tests/e2e/pilot",
  testMatch: "**/zz-walkthrough.spec.ts",
  fullyParallel: false, workers: 1, retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  globalSetup: "./tests/e2e/infra/version-check.ts",
  outputDir: "test-results/pilot",
  reporter: [["list"], ["html", { outputFolder: "playwright-report/pilot", open: "never" }]],
  use: { baseURL, ...devices["Desktop Chrome"], screenshot: "only-on-failure", trace: "retain-on-failure", video: "retain-on-failure" },
});
