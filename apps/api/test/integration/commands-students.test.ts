import { commandResponseSchema, type CommandResponse } from '@planejai/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import type { Database, DatabaseConnection } from '../../src/db/client';
import { auditLogs, commandSessions, enrollments, students } from '../../src/db/schema';
import { createStudentsCommand } from '../../src/modules/commands/create-students.command';
import type { Draft } from '../../src/modules/commands/engine';
import { connectTestDatabase, inRollback, SEED } from './helpers';

const CLASS_7B = 'd0000000-0000-4000-8000-000000000002';
/** Sufixo só com letras (nomes com números são recusados). */
const RUN = Date.now().toString(36).replace(/\d/g, (d) => 'abcdefghij'[Number(d)]!);
const NEW_STUDENT = `Teste Alfa ${RUN}`;

describe('/cadastrar-alunos (PGlite em memória)', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;

  async function send(text: string, sessionId?: string | null): Promise<CommandResponse> {
    const response = await app.inject({ method: 'POST', url: '/demo/commands', payload: { text, sessionId } });
    expect(response.statusCode).toBe(200);
    return commandResponseSchema.parse(response.json());
  }

  beforeAll(async () => {
    connection = await connectTestDatabase();
    app = await buildApp(loadEnv({ NODE_ENV: 'development', LOG_LEVEL: 'silent' }), {
      database: connection,
      teacherId: SEED.teacherAna,
    });
  });

  afterAll(async () => {
    // O banco injetado não é fechado pelo app.
    await app?.close();
    await connection?.close();
  });

  it('identifica novos, já cadastrados e já matriculados; grava só ao confirmar', async () => {
    const start = await send('/cadastrar-alunos');
    expect(start.prompt?.field).toBe('class');
    // Só turmas em que a Ana leciona.
    const year = new Date().getFullYear();
    expect(start.prompt?.options.map((o) => o.label)).toEqual(expect.arrayContaining([`7º A · ${year}`, `7º B · ${year}`]));
    expect(start.prompt?.options.map((o) => o.label).some((l) => l.startsWith('8º A'))).toBe(false);
    const sid = start.sessionId;

    const list = await send('7º B', sid);
    expect(list.prompt).toMatchObject({ field: 'students', placeholder: expect.stringContaining('Um aluno por linha') });

    const invalid = await send('Fulano 123\nCiclano de Tal', sid);
    expect(invalid.prompt?.field).toBe('students');
    expect(invalid.reply).toContain('Linha 1');

    const wrongCode = await send(`${NEW_STUDENT}; JF-0001`, sid);
    expect(wrongCode.reply).toContain('já pertence a **João Pedro Alves**');

    const confirm = await send(
      [
        `${NEW_STUDENT}; TA-${RUN}`, // novo
        'João Vitor Martins', // já está no 7º B
        'maria eduarda santos; jf-0002', // matrícula de aluna do 7º A (sem diferenciar maiúsculas)
        'Beatriz Nogueira', // homônimo: existe no 7º A, sem matrícula informada
      ].join('\n'),
      sid,
    );
    expect(confirm.status).toBe('confirming');
    expect(confirm.confirmation?.summary).toBe('Matricular 3 alunos no 7º B (' + new Date().getFullYear() + ') · 1 já estava na turma');
    expect(confirm.reply).toContain('Já está na turma (ignorado)');
    expect(confirm.reply).toContain('Já cadastrado na escola: só matricula');
    expect(confirm.reply).toContain('⚠️ homônimo');

    // Nada foi gravado até aqui.
    const before = await connection.db.select().from(students).where(eq(students.fullName, NEW_STUDENT));
    expect(before).toEqual([]);

    const [session] = await connection.db.select().from(commandSessions).where(eq(commandSessions.id, sid!));
    const draft = session!.data as Draft;

    // Gravação real, mas dentro de uma transação desfeita no final (seed e auditoria intactos).
    const outcome = await inRollback(connection, { actorId: SEED.teacherAna, source: 'chat' }, async (tx) => {
      const execution = await createStudentsCommand.execute(draft, {
        db: tx as unknown as Database,
        actorId: SEED.teacherAna,
        now: new Date(),
      });
      const created = await tx.select().from(students).where(eq(students.fullName, NEW_STUDENT));
      const roster = await tx
        .select({ studentId: enrollments.studentId })
        .from(enrollments)
        .where(and(eq(enrollments.classId, CLASS_7B), eq(enrollments.status, 'active')));
      const audit = created[0]
        ? await tx
            .select({ action: auditLogs.action, source: auditLogs.source, actorId: auditLogs.actorId })
            .from(auditLogs)
            .where(and(eq(auditLogs.entity, 'students'), eq(auditLogs.entityId, created[0].id)))
        : [];
      return { execution, created, roster, audit };
    });

    expect(outcome.execution.result).toMatchObject({ created: 2, enrolled: 3 });
    expect(outcome.execution.reply).toContain('3 alunos matriculados');
    expect(outcome.created).toHaveLength(1);
    expect(outcome.created[0]).toMatchObject({ schoolId: SEED.schoolJardim, registrationCode: `TA-${RUN}` });
    const rosterIds = outcome.roster.map((r) => r.studentId);
    expect(rosterIds).toContain(outcome.created[0]!.id);
    expect(rosterIds).toContain('f0000000-0000-4000-8000-000000000002'); // Maria Eduarda, reaproveitada
    expect(rosterIds.filter((id) => id === 'f0000000-0000-4000-8000-000000000007')).toHaveLength(1); // João Vitor, sem duplicar
    expect(outcome.audit).toEqual([{ action: 'insert', source: 'chat', actorId: SEED.teacherAna }]);

    await send('/cancelar', sid);
    const after = await connection.db.select().from(students).where(eq(students.fullName, NEW_STUDENT));
    expect(after).toEqual([]);
  });

  it('recusa quando todos já estão na turma', async () => {
    const start = await send('/cadastrar-alunos');
    await send('7º A', start.sessionId);
    const reply = await send('João Pedro Alves, Maria Eduarda Santos', start.sessionId);
    expect(reply.prompt?.field).toBe('students');
    expect(reply.reply).toContain('Todos esses alunos já estão matriculados no 7º A');
    await send('/cancelar', start.sessionId);
  });
});
