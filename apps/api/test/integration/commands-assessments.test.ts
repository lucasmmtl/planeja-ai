import { commandResponseSchema, demoDashboardSchema, type CommandResponse } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { createDatabase, type DatabaseConnection } from '../../src/db/client';
import { queryRows } from '../../src/db/query';
import { formatDateBr, todayIso } from '../../src/modules/commands/parsers';

/** /cadastrar-avaliacao numa instalação nova (sem bimestres) e o lançamento de notas em seguida. */
describe('/cadastrar-avaliacao → /lancar-nota (PGlite em memória)', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;
  const today = todayIso(new Date());
  const year = Number(today.slice(0, 4));

  const send = async (text: string, sessionId?: string | null): Promise<CommandResponse> => {
    const response = await app.inject({ method: 'POST', url: '/demo/commands', payload: { text, sessionId } });
    expect(response.statusCode, response.body).toBe(200);
    return commandResponseSchema.parse(response.json());
  };
  const dialog = async (command: string, answers: string[]) => {
    let current = await send(command);
    for (const answer of answers) current = await send(answer, current.sessionId);
    return current;
  };

  beforeAll(async () => {
    connection = await createDatabase();
    app = await buildApp(loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }), { database: connection });
    await app.inject({ method: 'POST', url: '/local/setup', payload: { fullName: 'Professora Exemplo', schoolName: 'Escola Alfa' } });
    expect((await dialog('/cadastrar-turma', [String(year), '7º A', 'pular', 'pular', 'Matemática', 'sim'])).saved).toBe(true);
    expect((await dialog('/cadastrar-alunos', ['Pedro Henrique Costa\nBeatriz Nogueira\nAna Clara Ribeiro', 'sim'])).saved).toBe(true);
  });

  afterAll(async () => {
    await app?.close();
    await connection?.close();
  });

  it('sem avaliações, /lancar-nota indica /cadastrar-avaliacao (com botão)', async () => {
    const response = await send('/lancar-nota');
    expect(response.status).toBe('cancelled');
    expect(response.reply).toContain('/cadastrar-avaliacao');
    expect(response.suggestions).toEqual(['/cadastrar-avaliacao']);
  });

  it('cadastra a avaliação com data e horário; bimestre pela data e bimestres padrão criados', async () => {
    const start = await send('/cadastrar-avaliacao');
    expect(start.reply).toContain('Turma: **7º A · Matemática**');
    expect(start.prompt?.field).toBe('title');

    const date = await send('Prova 1', start.sessionId);
    expect(date.prompt?.field).toBe('date');
    const wrongYear = await send(`10/03/${year + 1}`, start.sessionId);
    expect(wrongYear.reply).toContain(`ano letivo ${year}`);

    const time = await send('hoje', start.sessionId);
    expect(time.prompt?.field).toBe('time');
    expect(time.prompt?.optional).toBe(true);
    const badTime = await send('de manhã', start.sessionId);
    expect(badTime.reply).toContain('Não entendi o horário');

    const maxScore = await send('8h30', start.sessionId);
    expect(maxScore.reply).toMatch(/Bimestre: \*\*\dº bimestre\*\* \(pela data\)/);
    expect(maxScore.prompt?.field).toBe('maxScore');
    const weight = await send('pular', start.sessionId);
    expect(weight.prompt?.field).toBe('weight');
    const confirm = await send('2', start.sessionId);
    expect(confirm.status).toBe('confirming');
    expect(confirm.reply).toContain(`| Data | ${formatDateBr(today)} às 08:30 |`);
    expect(confirm.reply).toContain('| Tipo | Prova |');
    expect(confirm.reply).toContain('| Nota máxima | 10 |');
    expect(confirm.reply).toContain('| Peso | 2 |');
    expect(confirm.reply).toContain('serão criados os 4 bimestres padrão');

    const done = await send('sim', start.sessionId);
    expect(done.saved).toBe(true);
    // Modo contínuo: grava e já abre a próxima avaliação (o texto ainda indica o /lancar-nota).
    expect(done.reply).toContain('/lancar-nota');
    expect(done.reply).toContain('Vamos cadastrar **outra avaliação**.');
    expect(done.status).toBe('collecting');
    await send('/cancelar', done.sessionId);

    const [row] = await queryRows<{ title: string; type: string; d: string; t: string; weight: number; max: number; term: string }>(connection.db, sql`
      select a.title, a.type, a.assessment_date::text as d, to_char(a.assessment_time, 'HH24:MI') as t,
             a.weight::float8 as weight, a.max_score::float8 as max, t.name as term
        from assessments a join academic_terms t on t.id = a.term_id
    `);
    expect(row).toMatchObject({ title: 'Prova 1', type: 'exam', d: today, t: '08:30', weight: 2, max: 10 });
    const terms = await queryRows<{ n: number }>(connection.db, sql`select count(*)::int as n from academic_terms`);
    expect(terms[0]?.n).toBe(4);
  });

  it('horário é opcional; nome repetido na mesma turma é recusado', async () => {
    const start = await send('/cadastrar-avaliacao');
    const repeated = await send('prova 1', start.sessionId);
    expect(repeated.reply).toContain('Já existe a avaliação');
    await send('Trabalho de frações', start.sessionId);
    await send('hoje', start.sessionId);
    await send('pular', start.sessionId); // horário
    await send('5', start.sessionId); // nota máxima
    const confirm = await send('pular', start.sessionId); // peso
    expect(confirm.reply).toContain(`| Data | ${formatDateBr(today)} |`);
    expect(confirm.reply).toContain('| Tipo | Trabalho |');
    expect(confirm.reply).not.toContain('bimestres padrão'); // já existem
    expect((await send('sim', start.sessionId)).saved).toBe(true);
  });

  it('/lancar-nota lista as avaliações com data/horário e grava as notas', async () => {
    const start = await send('/lancar-nota');
    expect(start.prompt?.field).toBe('assessment');
    const day = `${today.slice(8, 10)}/${today.slice(5, 7)}`;
    const labels = start.prompt?.options.map((o) => o.label) ?? [];
    expect(labels).toEqual(
      expect.arrayContaining([
        expect.stringMatching(new RegExp(`^Prova 1 · ${day} às 08:30 · \\dº bimestre · 3 sem nota$`)),
        expect.stringMatching(new RegExp(`^Trabalho de frações · ${day} · \\dº bimestre · 3 sem nota$`)),
      ]),
    );

    const grades = await send(labels.find((l) => l.startsWith('Prova 1'))!, start.sessionId);
    expect(grades.prompt?.field).toBe('grades');
    const confirm = await send('Pedro Henrique; 7,5\nBeatriz 9\nAna Clara 6', start.sessionId);
    expect(confirm.status).toBe('confirming');
    expect((await send('sim', start.sessionId)).saved).toBe(true);

    const dashboard = demoDashboardSchema.parse((await app.inject({ method: 'GET', url: '/demo/dashboard' })).json());
    const prova = dashboard.assessments.find((a) => a.title === 'Prova 1');
    expect(prova).toMatchObject({ date: today, time: '08:30', gradedCount: 3, average: 7.5 });
  });
});
