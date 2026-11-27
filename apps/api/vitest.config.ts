import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    projects: [
      {
        test: {
          name: 'unit',
          include: ['test/**/*.test.ts'],
          exclude: ['test/integration/**'],
        },
      },
      {
        // Cada arquivo abre o próprio banco PGlite em memória (migrations + seed
        // fictício de test/fixtures/seed.sql). Não precisa de Docker nem de URL.
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          // Abrir o PGlite e aplicar migrations + seed leva alguns segundos.
          testTimeout: 30_000,
          hookTimeout: 60_000,
          // Em série: cada banco em memória consome bastante RAM e CPU.
          fileParallelism: false,
        },
      },
    ],
  },
});
