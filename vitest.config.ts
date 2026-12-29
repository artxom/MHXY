import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@electron': path.resolve(__dirname, 'electron'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'electron/**/*.test.ts', 'src/**/*.test.ts'],
    globals: false,
    testTimeout: 15000,
  },
});
