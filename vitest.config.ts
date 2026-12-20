import { defineConfig } from 'vitest/config';
import path from 'path';

/**
 * Vitest configuration (plan item 0.9).
 *
 * The unit tests cover pure logic, the local store and the rendered UI
 * (a11y sweeps run in jsdom).
 */
export default defineConfig({
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, '.') },
    ],
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    globals: false,
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      include: ['src/lib/**', 'src/store/**'],
    },
  },
});
