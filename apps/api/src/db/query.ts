import type { SQL } from 'drizzle-orm';
import type { Database } from './client';
import type { Transaction } from './transaction';

/** SQL cru (`sql\`...\``) devolvendo só as linhas, no banco ou dentro de uma transação. */
export async function queryRows<T extends Record<string, unknown>>(
  executor: Database | Transaction,
  query: SQL,
): Promise<T[]> {
  const result = await executor.execute<T>(query);
  return result.rows as T[];
}
