import { commandResponseSchema, type CommandResponse } from '@planejai/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import type { DatabaseConnection } from '../../src/db/client';
import { classes, commandSessions, subjects, teachingAssignments } from '../../src/db/schema';
import { connectTestDatabase, SEED } from './helpers';

/** O teste grava de verdade (o banco é em memória e descartado no final). */
const RUN = Date.now().toString(36);
const CLASS_NAME = `9º Teste ${RUN}`;
const NEW_SUBJECT = `Robótica ${RUN}`;

describe('/cadastrar-turma (PGlite em memória)', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;

  async function send(text: string, sessionId?: string | null): Promise<CommandResponse> {
    const response = await app.inject({ method: 'POST', url: '/demo/commands', payload: { text, sessionId } });
    expect(response.statusCode).toBe(200);
    return commandResponseSchema.parse(response.json());
  }

  beforeAll(async () => {
    connection = await connectTestDatabase();
    // Bruno tem duas escolas: o fluxo pergunta qual.
    app = await buildApp(loadEnv({ NODE_ENV: 'development', LOG_LEVEL: 'silent' }), {
      database: connection,
      teacherId: SEED.teacherBruno,
    });
  });

  afterAll(async () => {
    // O banco injetado não é fechado pelo app.
    await app?.close();
    await connection?.close();
  });

  it('pergunta campo a campo, confirma e grava turma, disciplina e vínculo', async () => {
    const start = await send('/cadastrar-turma');
    expect(start.prompt?.field).toBe('school');
    expect(start.prompt?.options.map((o) => o.label)).toEqual([
      'Colégio Estadual Vale Verde',
      'Escola Municipal Jardim das Flores',
    ]);
    const sid = start.sessionId;

    const year = await send('Colégio Estadual Vale Verde', sid);
    expect(year.prompt?.field).toBe('schoolYear');

    const name = await send('2027', sid);
    expect(name.prompt?.field).toBe('name');

    const grade = await send(CLASS_NAME, sid);
    expect(grade.prompt).toMatchObject({ field: 'gradeLevel', optional: true });
    expect(grade.prompt?.options[0]?.label).toBe('9º ano');

    const shift = await send('9º ano', sid);
    const subject = await send('vespertino', shift.sessionId);
    expect(subject.prompt?.field).toBe('subject');

    const confirm = await send(NEW_SUBJECT, sid);
    expect(confirm.status).toBe('confirming');
    expect(confirm.reply).toContain('será criada junto com a turma');

    const done = await send('Confirmar', sid);
    expect(done.saved).toBe(true);
    expect(done.tools.map((t) => t.name)).toEqual(['cadastrar_turma', 'cadastrar_disciplina', 'vincular_professor']);

    const [created] = await connection.db
      .select()
      .from(classes)
      .where(and(eq(classes.name, CLASS_NAME), eq(classes.schoolId, SEED.schoolValeVerde)));
    expect(created).toMatchObject({ schoolYear: 2027, gradeLevel: '9º ano', shift: 'afternoon' });

    const [assignment] = await connection.db
      .select({ teacherId: teachingAssignments.teacherId, subject: subjects.name })
      .from(teachingAssignments)
      .innerJoin(subjects, eq(subjects.id, teachingAssignments.subjectId))
      .where(eq(teachingAssignments.classId, created!.id));
    expect(assignment).toEqual({ teacherId: SEED.teacherBruno, subject: NEW_SUBJECT });

    const [session] = await connection.db.select().from(commandSessions).where(eq(commandSessions.id, sid!));
    expect(session).toMatchObject({ status: 'completed', userId: SEED.teacherBruno });
    expect(session?.result).toMatchObject({ classId: created!.id, subjectCreated: true });
  });

  it('recusa nome de turma repetido no mesmo ano e escola', async () => {
    const start = await send('/cadastrar-turma');
    const sid = start.sessionId;
    await send('Vale Verde', sid);
    await send('2027', sid);
    const again = await send(CLASS_NAME.toUpperCase(), sid);
    expect(again.prompt?.field).toBe('name');
    expect(again.reply).toContain('Já existe a turma');
    await send('/cancelar', sid);
  });

  it('não deixa um professor continuar a sessão de outro', async () => {
    const [foreign] = await connection.db
      .insert(commandSessions)
      .values({ userId: SEED.teacherAna, command: 'cadastrar-turma', step: 'name', expiresAt: new Date(Date.now() + 60_000) })
      .returning({ id: commandSessions.id });

    const reply = await send('8º C', foreign!.id);
    expect(reply.status).toBe('idle');
    const [untouched] = await connection.db.select().from(commandSessions).where(eq(commandSessions.id, foreign!.id));
    expect(untouched).toMatchObject({ status: 'collecting', data: {} });
  });
});
