import { defineConfig, devices } from '@playwright/test'

// Browser checks of the development-only component gallery, against their own Vite server. A separate
// file rather than a project in playwright.config.ts, because that configuration signs in to a running
// Teedy before any test. The test file is named `*.pw.ts`, which the e2e and visual runs do not collect.
const PORT = 5199

export default defineConfig({
  testDir: './e2e/component-gallery',
  testMatch: '*.pw.ts',
  forbidOnly: !!process.env.CI,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npx vite --mode gallery --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: false,
  },
})
