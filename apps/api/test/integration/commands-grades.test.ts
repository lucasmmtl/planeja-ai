import { commandResponseSchema, type CommandResponse } from '@planejai/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import type { Database, DatabaseConnection } from '../../src/db/client';
import { auditLogs, commandSessions, grades } from '../../src/db/schema';
import type { Draft } from '../../src/modules/commands/engine';
import { recordGradesCommand } from '../../src/modules/commands/record-grades.command';
import { connectTestDatabase, inRollback, SEED } from './helpers';

const TRABALHO = '90000000-0000-4000-8000-000000000002';
const BEATRIZ = 'f0000000-0000-4000-8000-000000000006';

describe('/lancar-nota (PGlite em memória)', () => {
  let connection: DatabaseConnection;
  const apps: FastifyInstance[] = [];

  async function appFor(teacherId: string) {
    const app = await buildApp(loadEnv({ NODE_ENV: 'development', LOG_LEVEL: 'silent' }), {
      database: connection,
      teacherId,
    });
    apps.push(app);
    return async (text: string, sessionId?: string | null): Promise<CommandResponse> => {
      const response = await app.inject({ method: 'POST', url: '/demo/commands', payload: { text, sessionId } });
      expect(response.statusCode).toBe(200);
      return commandResponseSchema.parse(response.json());
    };
  }

  beforeAll(async () => {
    connection = await connectTestDatabase();
  });

  afterAll(async () => {
    // O banco injetado não é fechado pelos apps.
    for (const app of apps) await app.close();
    await connection?.close();
  });

  it('lança nota nova e corrige nota existente, mostrando o antes e o depois', async () => {
    const send = await appFor(SEED.teacherAna);

    const start = await send('/lancar-nota');
    // 7º A é a única turma da Ana com avaliações: escolhida automaticamente.
    expect(start.reply).toContain('Turma: **7º A');
    expect(start.prompt?.field).toBe('assessment');
    const labels = start.prompt?.options.map((o) => o.label) ?? [];
    expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/^Prova 1 · /), expect.stringMatching(/^Trabalho em grupo: frações · .* · 1 sem nota$/)]));
    const sid = start.sessionId;

    const ask = await send(labels.find((l) => l.startsWith('Trabalho'))!, sid);
    expect(ask.prompt?.field).toBe('grades');
    expect(ask.reply).toContain('| Beatriz Nogueira | _sem nota_ |');

    const invalid = await send(['Fulano 7', 'Pedro 6', 'Ana Clara 11'].join('\n'), sid);
    expect(invalid.prompt?.field).toBe('grades');
    expect(invalid.reply).toContain('não encontrei "Fulano"');
    expect(invalid.reply).toContain('pode ser **João Pedro Alves** ou **Pedro Henrique Costa**');
    expect(invalid.reply).toContain('11 passa da nota máxima (10)');

    const confirm = await send(['Beatriz 9', 'Pedro Henrique; 6,5', 'jf-0001 8'].join('\n'), sid);
    expect(confirm.status).toBe('confirming');
    expect(confirm.confirmation?.summary).toBe('Lançar 2 notas em Trabalho em grupo: frações (7º A) · 1 correção');
    expect(confirm.reply).toContain('| Pedro Henrique Costa | 6 | **6,5** | ⚠️ Corrige nota lançada |');
    expect(confirm.reply).toContain('| João Pedro Alves | 8 | **8** | Sem mudança |');

    const [session] = await connection.db.select().from(commandSessions).where(eq(commandSessions.id, sid!));
    const draft = session!.data as Draft;

    const outcome = await inRollback(connection, { actorId: SEED.teacherAna, source: 'chat' }, async (tx) => {
      const execution = await recordGradesCommand.execute(draft, { db: tx as unknown as Database, actorId: SEED.teacherAna, now: new Date() });
      const saved = await tx
        .select({ studentId: grades.studentId, score: grades.score })
        .from(grades)
        .where(and(eq(grades.assessmentId, TRABALHO), inArray(grades.studentId, [BEATRIZ, SEED.studentPedroHenrique])));
      const [pedro] = await tx.select({ id: grades.id }).from(grades).where(and(eq(grades.assessmentId, TRABALHO), eq(grades.studentId, SEED.studentPedroHenrique)));
      const audit = await tx
        .select({ action: auditLogs.action, oldData: auditLogs.oldData, newData: auditLogs.newData, source: auditLogs.source })
        .from(auditLogs)
        .where(and(eq(auditLogs.entity, 'grades'), eq(auditLogs.entityId, pedro!.id), eq(auditLogs.action, 'update')));
      return { execution, saved, audit };
    });

    expect(outcome.execution.result).toEqual({ assessmentId: TRABALHO, written: 2, created: 1, corrected: 1 });
    expect(outcome.execution.reply).toContain('2 notas lançadas em **Trabalho em grupo: frações** (7º A): 1 nova e 1 corrigida');
    expect(outcome.execution.reply).toContain('Todos os alunos da turma têm nota');
    expect(Object.fromEntries(outcome.saved.map((g) => [g.studentId, Number(g.score)]))).toEqual({
      [BEATRIZ]: 9,
      [SEED.studentPedroHenrique]: 6.5,
    });
    expect(outcome.audit).toEqual([
      expect.objectContaining({ action: 'update', source: 'chat', oldData: expect.objectContaining({ score: 6 }), newData: expect.objectContaining({ score: 6.5 }) }),
    ]);

    await send('/cancelar', sid);
    const [untouched] = await connection.db.select({ score: grades.score }).from(grades).where(and(eq(grades.assessmentId, TRABALHO), eq(grades.studentId, SEED.studentPedroHenrique)));
    expect(Number(untouched!.score)).toBe(6);
  });

  it('avisa e encerra quando o professor não tem avaliações', async () => {
    const send = await appFor(SEED.teacherBruno);
    const reply = await send('/lancar-nota');
    expect(reply.status).toBe('cancelled');
    expect(reply.reply).toContain('ainda não tem avaliações');
  });

  it('não regrava notas iguais', async () => {
    const send = await appFor(SEED.teacherAna);
    const start = await send('/lancar-nota');
    await send('Prova 1', start.sessionId);
    const same = await send('João Pedro Alves 7,5', start.sessionId);
    expect(same.prompt?.field).toBe('grades');
    expect(same.reply).toContain('já estão lançadas com os mesmos valores');
    await send('/cancelar', start.sessionId);
  });
});
