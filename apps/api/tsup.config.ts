import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // Pacotes do workspace exportam TypeScript puro: precisam ser embutidos no bundle.
  noExternal: [/^@planejai\//],
});
