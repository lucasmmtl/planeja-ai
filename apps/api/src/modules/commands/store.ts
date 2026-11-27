import { and, eq } from 'drizzle-orm';
import type { Database } from '../../db/client';
import { commandSessions } from '../../db/schema';
import type { CommandSessionRecord, CommandSessionStore, Draft } from './engine';

type Row = typeof commandSessions.$inferSelect;

function toRecord(row: Row): CommandSessionRecord {
  return {
    id: row.id,
    command: row.command,
    status: row.status,
    step: row.step,
    data: (row.data ?? {}) as Draft,
    expiresAt: row.expiresAt,
    result: (row.result ?? null) as Record<string, unknown> | null,
  };
}

/**
 * Sessões de comando no Postgres. Toda leitura e escrita filtra pelo professor,
 * então um id de sessão de outra pessoa simplesmente "não existe".
 */
export function createCommandSessionStore(db: Database, userId: string): CommandSessionStore {
  return {
    async create(command, expiresAt) {
      const [row] = await db
        .insert(commandSessions)
        .values({ userId, command, expiresAt })
        .returning();
      return toRecord(row!);
    },

    async find(id) {
      const [row] = await db
        .select()
        .from(commandSessions)
        .where(and(eq(commandSessions.id, id), eq(commandSessions.userId, userId)))
        .limit(1);
      return row ? toRecord(row) : null;
    },

    async save(session) {
      await db
        .update(commandSessions)
        .set({
          status: session.status,
          step: session.step,
          data: session.data,
          expiresAt: session.expiresAt,
          ...(session.result !== undefined ? { result: session.result } : {}),
        })
        .where(and(eq(commandSessions.id, session.id), eq(commandSessions.userId, userId)));
    },
  };
}
