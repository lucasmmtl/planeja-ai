import { sql, type SQL } from 'drizzle-orm';
import { timestamp, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';

/** PK padrão: UUID gerado no banco. */
export const id = () => uuid().primaryKey().defaultRandom();

/**
 * `updated_at` é mantido por trigger (migration de triggers),
 * então também vale para alterações feitas fora da aplicação.
 */
export const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
};

export const softDelete = {
  deletedAt: timestamp({ withTimezone: true }),
};

/**
 * Gera `coluna in ('a', 'b')` para CHECK constraints a partir das listas
 * de `@planejai/shared`. Os valores são constantes do código (nunca entrada
 * do usuário), por isso o `sql.raw` é seguro aqui.
 */
export function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  const list = values.map((value) => `'${value.replaceAll("'", "''")}'`).join(', ');
  return sql`${column} in (${sql.raw(list)})`;
}

/**
 * Nome normalizado (minúsculo, sem acento, espaços colapsados) para busca
 * aproximada e unicidade. `public.normalize_text` é criada na primeira
 * migration (extensões) e é IMMUTABLE, por isso pode ser coluna gerada.
 * Recebe o nome SQL da coluna (e não a coluna) para evitar ciclo de tipos
 * em colunas geradas que referenciam a própria tabela.
 */
export function normalizedFrom(columnName: string): SQL {
  return sql`public.normalize_text(${sql.identifier(columnName)})`;
}

/** Índice GIN trigram para busca por similaridade (`%`, `similarity()`). */
export function trigram(column: AnyPgColumn): SQL {
  return sql`${column} extensions.gin_trgm_ops`;
}
