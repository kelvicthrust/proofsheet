import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: 'tests/browser',
  timeout: 30_000,
  workers: 1,
  retries: 0,
  reporter: 'list',
  use: { viewport: { width: 1290, height: 860 }, reducedMotion: 'reduce' },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit', viewport: { width: 390, height: 844 } } },
  ],
});
