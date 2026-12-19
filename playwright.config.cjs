// Playwright projects for the cross-browser + mobile matrix.
// The deep offline suite lives in tests/e2e/run.cjs and runs on Chromium;
// tests/e2e/matrix.spec.cjs runs the user-facing flows and viewport audits
// against every project below.
const { defineConfig, devices } = require('playwright/test');

module.exports = defineConfig({
  testDir: './tests/e2e',
  testMatch: /matrix\.spec\.cjs/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 180000,
  expect: { timeout: 10000 },
  reporter: [['list']],
  use: {
    headless: true,
    acceptDownloads: true,
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
    { name: 'pixel-7', use: { ...devices['Pixel 7'] } },
    { name: 'iphone-14', use: { ...devices['iPhone 14'] } },
  ],
});
