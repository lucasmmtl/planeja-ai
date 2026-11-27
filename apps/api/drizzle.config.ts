import { defineConfig } from 'drizzle-kit';

/**
 * O drizzle-kit só GERA as migrations SQL a partir do schema TypeScript.
 * Quem APLICA é a própria API ao abrir o banco local (`src/db/migrate.ts`),
 * junto com as migrations SQL manuais (extensões, triggers de auditoria, RLS).
 */
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './migrations',
  casing: 'snake_case',
  schemaFilter: ['public'],
  migrations: { prefix: 'supabase' },
  strict: true,
  verbose: true,
});
