import { readFileSync } from 'node:fs';
import { createDatabase, type DatabaseConnection } from '../../src/db/client';
import { withTx, type AuditContext, type Transaction } from '../../src/db/transaction';

/** IDs fixos de test/fixtures/seed.sql (dados fictícios). */
export const SEED = {
  teacherAna: '11111111-1111-4111-8111-111111111111',
  teacherBruno: '22222222-2222-4222-8222-222222222222',
  schoolJardim: 'a0000000-0000-4000-8000-000000000001',
  schoolValeVerde: 'a0000000-0000-4000-8000-000000000002',
  class7A: 'd0000000-0000-4000-8000-000000000001',
  class8A: 'd0000000-0000-4000-8000-000000000003',
  studentJoaoPedro: 'f0000000-0000-4000-8000-000000000001',
  studentPedroHenrique: 'f0000000-0000-4000-8000-000000000003',
  studentJoaquim: 'f0000000-0000-4000-8000-000000000011',
  assessmentProva1: '90000000-0000-4000-8000-000000000001',
} as const;

const seedSql = readFileSync(new URL('../fixtures/seed.sql', import.meta.url), 'utf8');

/**
 * Banco novo, só em memória (PGlite), com as migrations e o seed fictício.
 * Cada arquivo de teste tem o seu: nada do que um teste grava vaza para outro.
 * Feche com `connection.close()` no `afterAll`.
 */
export async function connectTestDatabase(): Promise<DatabaseConnection> {
  const connection = await createDatabase();
  try {
    await connection.db.$client.exec(seedSql);
    // O seed marca a origem como "system" na sessão inteira; a API usa a mesma
    // (e única) conexão, então volta ao estado de uma sessão recém-aberta.
    await connection.db.$client.exec(`select set_config('app.source', '', false)`);
  } catch (error) {
    await connection.close();
    throw error;
  }
  return connection;
}

class Rollback extends Error {}

/**
 * Roda `fn` em transação e sempre desfaz no final, mantendo o seed intacto.
 * Retorna o valor produzido por `fn`.
 *
 * Atenção: o PGlite tem uma única conexão. Dentro de `fn`, use só `tx`
 * (nunca `connection.db`), senão a consulta espera a transação terminar e trava.
 */
export async function inRollback<T>(
  connection: DatabaseConnection,
  context: AuditContext,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  let result: T | undefined;
  try {
    await withTx(connection.db, context, async (tx) => {
      result = await fn(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return result as T;
}
