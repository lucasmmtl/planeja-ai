import type { AuditSource } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from './client';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Quem está alterando os dados e por qual canal. Lido pelos triggers de auditoria. */
export interface AuditContext {
  /** Sempre o `sub` do JWT validado, nunca um valor vindo do modelo ou do body. */
  actorId: string;
  source: AuditSource;
  conversationId?: string;
}

const auditContextSchema = z.object({
  actorId: z.uuid(),
  source: z.enum(['chat', 'ui', 'system']),
  conversationId: z.uuid().optional(),
});

/**
 * Executa `fn` em uma transação com o contexto de auditoria definido.
 * `set_config(..., true)` vale só para a transação corrente. Isso é essencial
 * no banco local (PGlite), que tem uma única conexão compartilhada: um
 * `set_config(..., false)` valeria para todas as requisições seguintes.
 *
 * Toda escrita em notas, faltas, matrículas e alunos DEVE passar por aqui;
 * caso contrário o audit_log fica com actor nulo e source "system".
 */
export async function withTx<T>(
  db: Database,
  context: AuditContext,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const { actorId, source, conversationId } = auditContextSchema.parse(context);

  return db.transaction(async (tx) => {
    await tx.execute(sql`
      select
        set_config('app.actor_id', ${actorId}, true),
        set_config('app.source', ${source}, true),
        set_config('app.conversation_id', ${conversationId ?? ''}, true)
    `);
    return fn(tx);
  });
}
