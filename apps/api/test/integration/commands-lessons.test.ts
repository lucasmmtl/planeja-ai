import { commandResponseSchema, demoDashboardSchema, type CommandResponse } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { createDatabase, type DatabaseConnection } from '../../src/db/client';
import { queryRows } from '../../src/db/query';
import { addDays, formatDateBr, todayIso } from '../../src/modules/commands/parsers';

/** /cadastrar-aula e /cadastrar-falta numa instalação nova (sem seed). */
describe('/cadastrar-aula e /cadastrar-falta (PGlite em memória)', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;
  const today = todayIso(new Date());
  const yesterday = addDays(today, -1);

  const send = async (text: string, sessionId?: string | null): Promise<CommandResponse> => {
    const response = await app.inject({ method: 'POST', url: '/demo/commands', payload: { text, sessionId } });
    expect(response.statusCode, response.body).toBe(200);
    return commandResponseSchema.parse(response.json());
  };
  /** Responde as perguntas em sequência e devolve a última resposta. */
  const dialog = async (command: string, answers: string[]) => {
    let current = await send(command);
    for (const answer of answers) current = await send(answer, current.sessionId);
    return current;
  };

  const attendanceOf = async (date: string) =>
    queryRows<{ full_name: string; status: string; sequence: number }>(connection.db, sql`
      select s.full_name, a.status, l.sequence::int as sequence
        from attendances a
        join students s on s.id = a.student_id
        join lessons l on l.id = a.lesson_id
       where l.lesson_date = ${date}::date
       order by l.sequence, s.full_name
    `);

  beforeAll(async () => {
    connection = await createDatabase();
    app = await buildApp(loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }), { database: connection });
    await app.inject({ method: 'POST', url: '/local/setup', payload: { fullName: 'Professora Exemplo', schoolName: 'Escola Alfa' } });
    expect((await dialog('/cadastrar-turma', ['2026', '7º A', 'pular', 'pular', 'Matemática', 'sim'])).saved).toBe(true);
    const students = await dialog('/cadastrar-alunos', ['Pedro Henrique Costa\nBeatriz Nogueira; B-02\nAna Clara Ribeiro', 'sim']);
    expect(students.saved).toBe(true);
  });

  afterAll(async () => {
    await app?.close();
    await connection?.close();
  });

  it('sem turma, os dois comandos explicam o que fazer', async () => {
    const empty = await createDatabase();
    const other = await buildApp(loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }), { database: empty });
    try {
      await other.inject({ method: 'POST', url: '/local/setup', payload: { fullName: 'Sem Turma', schoolName: 'Escola Beta' } });
      for (const command of ['/cadastrar-aula', '/cadastrar-falta']) {
        const response = commandResponseSchema.parse((await other.inject({ method: 'POST', url: '/demo/commands', payload: { text: command } })).json());
        expect(response.status).toBe('cancelled');
        expect(response.reply).toContain('/cadastrar-turma');
      }
    } finally {
      await other.close();
      await empty.close();
    }
  });

  it('/cadastrar-aula registra a aula dada e marca todos como presentes', async () => {
    const start = await send('/cadastrar-aula');
    expect(start.reply).toContain('Turma: **7º A · Matemática**');
    expect(start.prompt?.field).toBe('date');

    const invalid = await send('31/02', start.sessionId);
    expect(invalid.reply).toContain('Não entendi a data');

    const topic = await send('ontem', start.sessionId);
    expect(topic.prompt?.field).toBe('topic');
    const confirm = await send('Frações equivalentes', start.sessionId);
    expect(confirm.status).toBe('confirming');
    expect(confirm.reply).toContain('3 alunos ativos');

    const done = await send('sim', start.sessionId);
    expect(done.saved).toBe(true);
    expect(done.reply).toContain('/cadastrar-falta');
    expect(done.reply).toContain('Vamos registrar **outra aula**.');
    expect(done.prompt?.field).toBe('date'); // turma única: preenchida sozinha na nova rodada
    await send('/cancelar', done.sessionId);
    expect(await attendanceOf(yesterday)).toEqual([
      { full_name: 'Ana Clara Ribeiro', status: 'present', sequence: 1 },
      { full_name: 'Beatriz Nogueira', status: 'present', sequence: 1 },
      { full_name: 'Pedro Henrique Costa', status: 'present', sequence: 1 },
    ]);
  });

  it('segunda aula no mesmo dia vira a 2ª aula; data futura fica prevista e sem chamada', async () => {
    const second = await send('/cadastrar-aula');
    const note = await send('ontem', second.sessionId);
    expect(note.reply).toContain('2ª aula');
    expect((await dialog('pular', ['sim'])).status).toBe('idle'); // "pular" fora de sessão não abre nada
    await send('pular', second.sessionId);
    expect((await send('sim', second.sessionId)).saved).toBe(true);

    const tomorrow = addDays(today, 1);
    const future = await dialog('/cadastrar-aula', [formatDateBr(tomorrow, false), 'pular']);
    expect(future.reply).toContain('Prevista');
    expect((await send('sim', future.sessionId)).saved).toBe(true);

    const lessons = await queryRows<{ lesson_date: string; sequence: number; status: string }>(connection.db, sql`
      select lesson_date::text, sequence::int as sequence, status from lessons order by lesson_date, sequence
    `);
    expect(lessons).toEqual([
      { lesson_date: yesterday, sequence: 1, status: 'taught' },
      { lesson_date: yesterday, sequence: 2, status: 'taught' },
      { lesson_date: tomorrow, sequence: 1, status: 'scheduled' },
    ]);
    expect(await attendanceOf(tomorrow)).toEqual([]);
  });

  it('/cadastrar-falta pergunta qual aula quando há duas no dia e grava faltas (inclusive justificada)', async () => {
    const start = await send('/cadastrar-falta');
    expect(start.prompt?.field).toBe('date');
    const futureDate = await send(formatDateBr(addDays(today, 1), false), start.sessionId);
    expect(futureDate.reply).toContain('só pode ser feita a partir desse dia');

    const which = await send('ontem', start.sessionId);
    expect(which.prompt?.field).toBe('lesson');
    expect(which.prompt?.options.map((o) => o.label)).toEqual(['1ª aula · Frações equivalentes', '2ª aula']);

    const list = await send('1', start.sessionId);
    expect(list.prompt?.field).toBe('absences');
    expect(list.reply).toContain('| Pedro Henrique Costa | — | Presente |');

    const unknown = await send('Fulano', start.sessionId);
    expect(unknown.reply).toContain('não encontrei "Fulano"');

    const confirm = await send('Pedro\nB-02; justificada', start.sessionId);
    expect(confirm.status).toBe('confirming');
    expect(confirm.reply).toContain('| Pedro Henrique Costa | Presente | **Falta** |');
    expect(confirm.reply).toContain('| Beatriz Nogueira | Presente | **Falta justificada** |');

    const done = await send('sim', start.sessionId);
    expect(done.saved).toBe(true);
    expect(done.reply).toContain('1 falta e 1 falta justificada');

    expect((await attendanceOf(yesterday)).filter((r) => r.sequence === 1)).toEqual([
      { full_name: 'Ana Clara Ribeiro', status: 'present', sequence: 1 },
      { full_name: 'Beatriz Nogueira', status: 'justified', sequence: 1 },
      { full_name: 'Pedro Henrique Costa', status: 'absent', sequence: 1 },
    ]);
  });

  it('refazer a chamada corrige a anterior e a auditoria guarda o valor antigo', async () => {
    const same = await dialog('/cadastrar-falta', ['ontem', '1']);
    const unchanged = await send('Pedro\nBeatriz; justificada', same.sessionId);
    expect(unchanged.reply).toContain('Nada a alterar');

    const confirm = await send('ninguém', same.sessionId);
    expect(confirm.reply).toContain('Passam a ficar **presentes**');
    expect((await send('sim', same.sessionId)).saved).toBe(true);

    const statuses = (await attendanceOf(yesterday)).filter((r) => r.sequence === 1).map((r) => r.status);
    expect(statuses).toEqual(['present', 'present', 'present']);

    const audit = await queryRows<{ old_status: string; new_status: string; source: string }>(connection.db, sql`
      select old_data ->> 'status' as old_status, new_data ->> 'status' as new_status, source
        from audit_logs
       where entity = 'attendances' and action = 'update'
       order by created_at
    `);
    // Registros da mesma transação têm o mesmo created_at: compara sem depender da ordem.
    expect(audit.map((a) => `${a.old_status}→${a.new_status} (${a.source})`).sort()).toEqual([
      'absent→present (chat)',
      'justified→present (chat)',
      'present→absent (chat)',
      'present→justified (chat)',
    ]);
  });

  it('dia sem aula: a chamada registra a aula junto e entra no painel', async () => {
    const start = await dialog('/cadastrar-falta', ['hoje']);
    expect(start.reply).toContain('ela será registrada junto com a chamada');
    expect(start.prompt?.field).toBe('absences');
    const confirm = await send('Ana Clara', start.sessionId);
    expect(confirm.reply).toContain('_(nova)_');
    const done = await send('sim', start.sessionId);
    expect(done.reply).toContain('A aula desse dia também foi registrada.');

    const dashboard = demoDashboardSchema.parse((await app.inject({ method: 'GET', url: '/demo/dashboard' })).json());
    const ana = dashboard.students.find((s) => s.fullName === 'Ana Clara Ribeiro');
    expect(ana?.absences).toBe(1);
    expect(dashboard.todayLessons).toHaveLength(1);
  });
});
