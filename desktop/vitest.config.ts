import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, '../src') } },
  test: {
    include: ['desktop/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['src/test/setup-env.ts'],
    globalSetup: ['src/test/test-homes.ts'],
    // The same limits as the root config, for the same runner: macos-15-intel took over
    // 10 seconds to start Chromium in a beforeAll, and over 5 to draw the first page.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
