import type { PGlite } from '@electric-sql/pglite';
import type { Resources } from '../runtime/resources';

/**
 * O schema foi escrito para o Postgres do Supabase. No banco local (PGlite)
 * criamos antes o mínimo que as migrations esperam encontrar: o schema
 * `extensions`, a tabela `auth.users` (o perfil do professor referencia o id
 * dela) e os papéis `anon`/`authenticated` citados nos `revoke`.
 */
const PRELUDE = `
create schema if not exists extensions;
create schema if not exists auth;
create table if not exists auth.users (
  id uuid primary key,
  email text,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
end;
$$;
create schema if not exists planejai_meta;
create table if not exists planejai_meta.migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);
`;

const BREAKPOINT = '--> statement-breakpoint';

/**
 * Aplica, em ordem, as migrations ainda não aplicadas (`migrations/*.sql`).
 * Cada arquivo roda numa transação: se falhar, o banco fica como estava.
 */
export async function migrate(pg: PGlite, resources: Resources): Promise<string[]> {
  await pg.exec(PRELUDE);
  const done = new Set(
    (await pg.query<{ name: string }>('select name from planejai_meta.migrations')).rows.map((r) => r.name),
  );

  const applied: string[] = [];
  for (const path of resources.list('migrations/').filter((p) => p.endsWith('.sql'))) {
    const name = path.slice('migrations/'.length);
    if (done.has(name)) continue;
    const sql = resources.read(path)!.toString('utf8');
    await pg.transaction(async (tx) => {
      for (const statement of sql.split(BREAKPOINT)) {
        if (statement.trim()) await tx.exec(statement);
      }
      await tx.query('insert into planejai_meta.migrations (name) values ($1)', [name]);
    });
    applied.push(name);
  }
  return applied;
}
