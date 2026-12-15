// Browser tests for the editor (test/e2e). Run with `npm run test:e2e`.
//
// Starts the API server and the Vite dev server if they aren't already
// running (dev mode is needed: the tests read the engine through the
// window.__engine hook App.jsx sets only in development). The 3D view is
// drawn with software WebGL, so no graphics card is needed.
//
// First time on a machine: `npx playwright install chromium`.
// To use a Chrome that's already installed instead, set CHROME_PATH.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'test/e2e',
  outputDir: 'test/e2e-results',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // One editor at a time: the 3D view is drawn in software and is slow.
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    viewport: { width: 1280, height: 800 },
    launchOptions: {
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    },
  },
  webServer: [
    // Practice mode: the "Make" tests get a model from the library instead of calling the AI.
    { command: 'node server/index.js', port: 3001, reuseExistingServer: true, timeout: 30_000, env: { GENERATION_PRACTICE: '1' } },
    { command: 'npx vite --port 5173 --strictPort', port: 5173, reuseExistingServer: true, timeout: 60_000 },
  ],
});
