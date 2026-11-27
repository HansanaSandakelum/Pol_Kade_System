import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globalSetup: ['./tests/globalSetup.ts'],
    setupFiles: ['./tests/setupEnv.ts'],
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 60000,
    coverage: {
      provider: 'v8',
      all: false,
      include: ['src/lib/**', 'src/modules/**/service.ts', 'src/modules/**/*.service.ts'],
      reporter: ['text-summary', 'html'],
    },
  },
});
