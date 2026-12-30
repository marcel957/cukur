import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:5174', trace: 'retain-on-failure', screenshot: 'only-on-failure', video: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 960 } } }],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5174',
    reuseExistingServer: false,
    timeout: 120_000,
    env: { SEED_DEMO: 'true', PORT: '3001', CUKUR_VITE_PORT: '5174', CUKUR_LOCAL_DB_DIR: '.local/e2e', CUKUR_LOCAL_DB_PORT: '55435' },
  },
});
