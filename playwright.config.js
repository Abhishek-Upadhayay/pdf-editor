import { defineConfig, devices } from '@playwright/test';

// E2E_TARGET=preview runs the suite against the production build (with its
// Content Security Policy) instead of the dev server.
const preview = process.env.E2E_TARGET === 'preview';
const port = preview ? 4173 : 5173;

export default defineConfig({
  testDir: 'e2e',
  timeout: 30_000,
  fullyParallel: true,
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${port}`,
    viewport: { width: 1280, height: 800 },
    acceptDownloads: true,
  },
  webServer: {
    command: preview
      ? `npm run build && npx vite preview --host 127.0.0.1 --port ${port} --strictPort`
      : `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
