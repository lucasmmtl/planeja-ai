import { commandResponseSchema, localProfileSchema, type CommandResponse } from '@planejai/shared';
import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { createDatabase, type DatabaseConnection } from '../../src/db/client';
import { queryRows } from '../../src/db/query';
import { addDays, formatDateBr, todayIso } from '../../src/modules/commands/parsers';

/** /editar e /excluir numa instalação nova (dados fictícios). */
describe('/editar e /excluir (PGlite em memória)', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;
  const today = todayIso(new Date());
  const year = Number(today.slice(0, 4));
  const yesterday = addDays(today, -1);
  const twoDaysAgo = addDays(today, -2);
  // Data futura no mesmo ano (para a aula prevista), quando houver; senão, ontem mesmo.
  const future = addDays(today, 3).startsWith(String(year)) ? addDays(today, 3) : null;

  const send = async (text: string, sessionId?: string | null, schoolId?: string | null): Promise<CommandResponse> => {
    const response = await app.inject({ method: 'POST', url: '/demo/commands', payload: { text, sessionId, schoolId } });
    expect(response.statusCode, response.body).toBe(200);
    return commandResponseSchema.parse(response.json());
  };
  const dialog = async (command: string, answers: string[], schoolId?: string | null) => {
    let current = await send(command, null, schoolId);
    for (const answer of answers) current = await send(answer, current.sessionId, schoolId);
    return current;
  };
  /** Roda o diálogo, confirma e sai do modo contínuo. */
  const run = async (command: string, answers: string[], schoolId?: string | null) => {
    const done = await dialog(command, [...answers, 'sim'], schoolId);
    if (done.sessionId && done.status === 'collecting') await send('/cancelar', done.sessionId, schoolId);
    return done;
  };
  const rows = <T extends Record<string, unknown>>(query: ReturnType<typeof sql>) => queryRows<T>(connection.db, query);
  const br = (iso: string) => formatDateBr(iso, false);

  beforeAll(async () => {
    connection = await createDatabase();
    app = await buildApp(loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent', RATE_LIMIT_MAX: '1000' }), { database: connection });
    await app.inject({ method: 'POST', url: '/local/setup', payload: { fullName: 'Professora Exemplo', schoolName: 'Escola Alfa' } });
    expect((await run('/cadastrar-turma', [String(year), '7º A', 'pular', 'pular', 'Matemática'])).saved).toBe(true);
    expect((await run('/cadastrar-turma', [String(year), '8º B', 'pular', 'pular', 'Matemática'])).saved).toBe(true);
    expect((await run('/cadastrar-alunos', ['7º A', 'Pedro Henrique Costa; EX-01\nBeatriz Nogueira; EX-02\nAna Clara Ribeiro'])).saved).toBe(true);
    expect((await run('/cadastrar-alunos', ['8º B', 'Carlos Teste; EX-03'])).saved).toBe(true);
    expect((await run('/cadastrar-aula', ['7º A', br(twoDaysAgo), 'Frações'])).saved).toBe(true);
    expect((await run('/cadastrar-falta', ['7º A', br(twoDaysAgo), 'Pedro'])).saved).toBe(true);
    expect((await run('/cadastrar-avaliacao', ['7º A', 'Prova 1', br(yesterday), 'pular', 'pular', 'pular'])).saved).toBe(true);
    expect((await run('/lancar-nota', ['7º A', 'Pedro; 7\nBeatriz; 9,5'])).saved).toBe(true);
  });

  afterAll(async () => {
    await app?.close();
    await connection?.close();
  });

  it('aparece no menu e pergunta o tipo de item', async () => {
    const start = await send('/editar');
    expect(start.prompt?.field).toBe('kind');
    expect(start.prompt?.options.map((o) => o.label)).toEqual(['Escola', 'Turma', 'Aluno', 'Aula', 'Avaliação']);
    await send('/cancelar', start.sessionId);
  });

  it('/editar turma: muda o nome, recusa nome repetido e mostra antes → depois', async () => {
    const item = await send('/editar turma');
    expect(item.prompt?.field).toBe('item');
    const attribute = await send('7º A', item.sessionId);
    expect(attribute.prompt?.options.map((o) => o.label)).toEqual(['Nome', 'Série/ano escolar', 'Turno']);
    const value = await send('Nome', item.sessionId);
    expect(value.reply).toContain('**Nome** atual: **7º A**');
    const repeated = await send('8º b', item.sessionId);
    expect(repeated.reply).toContain('Já existe a turma **8º b**');
    const confirm = await send('7º C', item.sessionId);
    expect(confirm.status).toBe('confirming');
    expect(confirm.reply).toContain('| Nome | 7º A | **7º C** |');
    const done = await send('sim', item.sessionId);
    expect(done.saved).toBe(true);
    expect(done.reply).toContain('Vamos **editar outro item**.');
    await send('/cancelar', done.sessionId);
    expect(await rows<{ name: string }>(sql`select name from classes order by name`)).toEqual([{ name: '7º C' }, { name: '8º B' }]);
  });

  it('/editar turma: turno e "Deixar em branco"', async () => {
    expect((await run('/editar turma', ['7º C', 'Turno', 'Tarde'])).saved).toBe(true);
    const clear = await dialog('/editar turma', ['7º C', 'Turno']);
    expect(clear.prompt?.options.map((o) => o.label)).toContain('Deixar em branco');
    expect((await send('Deixar em branco', clear.sessionId)).reply).toContain('| Turno | Tarde | **—** |');
    await send('/cancelar', clear.sessionId);
  });

  it('/editar aluno: matrícula repetida é recusada; nome corrigido', async () => {
    const value = await dialog('/editar aluno', ['7º C', 'Beatriz', 'Matrícula']);
    expect(value.reply).toContain('**Matrícula** atual: **EX-02**');
    expect((await send('ex-01', value.sessionId)).reply).toContain('já é de **Pedro Henrique Costa**');
    await send('/cancelar', value.sessionId);

    expect((await run('/editar aluno', ['7º C', 'Beatriz', 'Nome', 'Beatriz Nogueira Souza'])).saved).toBe(true);
    const [row] = await rows<{ full_name: string }>(sql`select full_name from students where registration_code = 'EX-02'`);
    expect(row?.full_name).toBe('Beatriz Nogueira Souza');
  });

  it('/editar aula: aula dada não vai para o futuro; conteúdo e data mudam', async () => {
    const value = await dialog('/editar aula', ['7º C', br(twoDaysAgo), 'Data']);
    if (future) expect((await send(br(future), value.sessionId)).reply).toContain('não pode ir para uma data futura');
    const confirm = await send(br(yesterday), value.sessionId);
    expect(confirm.status).toBe('confirming');
    expect((await send('sim', confirm.sessionId)).saved).toBe(true);
    await send('/cancelar');

    expect((await run('/editar aula', ['7º C', br(yesterday), 'Conteúdo', 'Frações equivalentes'])).saved).toBe(true);
    const lessons = await rows<{ d: string; topic: string; absences: number }>(sql`
      select l.lesson_date::text as d, l.topic, (select count(*)::int from attendances a where a.lesson_id = l.id and a.status = 'absent') as absences
        from lessons l
    `);
    // A falta do Pedro acompanha a aula na nova data.
    expect(lessons).toEqual([{ d: yesterday, topic: 'Frações equivalentes', absences: 1 }]);
  });

  it('/editar aula: prevista que muda para hoje vira dada, com todos presentes', async () => {
    if (!future) return;
    expect((await run('/cadastrar-aula', ['8º B', br(future), 'Revisão'])).saved).toBe(true);
    const value = await dialog('/editar aula', ['8º B', br(future), 'Data']);
    const confirm = await send('hoje', value.sessionId);
    expect(confirm.reply).toContain('passa a **dada**');
    expect((await send('sim', confirm.sessionId)).saved).toBe(true);
    const [lesson] = await rows<{ status: string; present: number }>(sql`
      select l.status, (select count(*)::int from attendances a where a.lesson_id = l.id and a.status = 'present') as present
        from lessons l where l.topic = 'Revisão'
    `);
    expect(lesson).toEqual({ status: 'taught', present: 1 });
  });

  it('/editar avaliacao: nota máxima abaixo de uma nota lançada é recusada; peso e data mudam', async () => {
    const value = await dialog('/editar avaliacao', ['7º C', 'Prova 1', 'Nota máxima']);
    expect((await send('9', value.sessionId)).reply).toContain('Já há nota **9,5**');
    await send('/cancelar', value.sessionId);

    expect((await run('/editar avaliacao', ['7º C', 'Prova 1', 'Peso', '2'])).saved).toBe(true);
    expect((await run('/editar avaliacao', ['7º C', 'Prova 1', 'Horário', '10h'])).saved).toBe(true);
    const wrongYear = await dialog('/editar avaliacao', ['7º C', 'Prova 1', 'Data', `10/03/${year + 1}`]);
    expect(wrongYear.reply).toContain(`ano letivo ${year}`);
    await send('/cancelar', wrongYear.sessionId);

    const [row] = await rows<{ weight: number; t: string }>(sql`select weight::float8 as weight, to_char(assessment_time, 'HH24:MI') as t from assessments`);
    expect(row).toEqual({ weight: 2, t: '10:00' });
  });

  it('/editar escola: nome e cidade (com a escola escolhida no topo)', async () => {
    const [school] = await rows<{ id: string }>(sql`select id from schools`);
    const start = await send('/editar escola', null, school!.id);
    expect(start.reply).toContain('Escola: **Escola Alfa**');
    expect(start.prompt?.field).toBe('attribute');
    await send('Nome', start.sessionId, school!.id);
    await send('Escola Alfa Modelo', start.sessionId, school!.id);
    expect((await send('sim', start.sessionId, school!.id)).saved).toBe(true);
    const profile = localProfileSchema.parse((await app.inject({ method: 'GET', url: '/local/profile' })).json());
    expect(profile.schools.map((s) => s.name)).toEqual(['Escola Alfa Modelo']);
  });

  it('/excluir aula: apaga a aula e a chamada', async () => {
    const confirm = await dialog('/excluir aula', ['7º C', br(yesterday)]);
    expect(confirm.status).toBe('confirming');
    expect(confirm.reply).toContain('a chamada da aula (3 alunos, 1 falta)');
    expect((await send('sim', confirm.sessionId)).saved).toBe(true);
    await send('/cancelar');
    const [n] = await rows<{ lessons: number; attendances: number }>(sql`
      select (select count(*)::int from lessons l join teaching_assignments ta on ta.id = l.teaching_assignment_id join classes c on c.id = ta.class_id where c.name = '7º C') as lessons,
             (select count(*)::int from attendances a join students s on s.id = a.student_id where s.registration_code = 'EX-01') as attendances
    `);
    expect(n).toEqual({ lessons: 0, attendances: 0 });
  });

  it('/excluir aluno: transferência mantém o histórico; apagar o cadastro remove tudo (com auditoria)', async () => {
    const mode = await dialog('/excluir aluno', ['7º C', 'Ana Clara']);
    expect(mode.prompt?.field).toBe('mode');
    const confirm = await send('Foi transferido(a)', mode.sessionId);
    expect(confirm.reply).toContain('continuam no histórico');
    expect((await send('sim', confirm.sessionId)).saved).toBe(true);
    await send('/cancelar');
    const [enrollment] = await rows<{ status: string; left_on: string | null }>(sql`
      select e.status, e.left_on::text from enrollments e join students s on s.id = e.student_id where s.full_name = 'Ana Clara Ribeiro'
    `);
    expect(enrollment).toEqual({ status: 'transferred', left_on: today });

    const erase = await dialog('/excluir aluno', ['7º C', 'Pedro', 'Apagar o cadastro']);
    expect(erase.reply).toContain('1 matrícula');
    expect(erase.reply).toContain('1 nota');
    expect((await send('sim', erase.sessionId)).saved).toBe(true);
    await send('/cancelar');
    expect(await rows(sql`select id from students where registration_code = 'EX-01'`)).toEqual([]);
    const audit = await rows<{ entity: string }>(sql`select distinct entity from audit_logs where action = 'delete' order by entity`);
    expect(audit.map((a) => a.entity)).toEqual(expect.arrayContaining(['enrollments', 'grades', 'students']));
  });

  it('/excluir avaliacao: apaga as notas junto', async () => {
    const confirm = await dialog('/excluir avaliacao', ['7º C', 'Prova 1']);
    expect(confirm.reply).toContain('1 nota lançada');
    expect((await send('sim', confirm.sessionId)).saved).toBe(true);
    await send('/cancelar');
    expect(await rows(sql`select id from assessments`)).toEqual([]);
    expect(await rows(sql`select id from grades`)).toEqual([]);
  });

  it('/excluir turma: pede o nome digitado e apaga alunos que ficaram sem turma', async () => {
    const typed = await dialog('/excluir turma', ['8º B']);
    expect(typed.prompt?.field).toBe('typedName');
    expect(typed.reply).toContain('não pode ser desfeito');
    expect((await send('8º A', typed.sessionId)).reply).toContain('O nome não confere');
    const confirm = await send('8º b', typed.sessionId);
    expect(confirm.status).toBe('confirming');
    expect((await send('sim', confirm.sessionId)).saved).toBe(true);
    await send('/cancelar');
    expect(await rows<{ name: string }>(sql`select name from classes`)).toEqual([{ name: '7º C' }]);
    expect(await rows(sql`select id from students where registration_code = 'EX-03'`)).toEqual([]);
  });

  it('/excluir escola: a única escola não pode sair; com duas, apaga a escolhida e tudo dela', async () => {
    const only = await dialog('/excluir', ['Escola']);
    expect(only.status).toBe('cancelled');
    expect(only.reply).toContain('só tem uma escola');

    const added = await app.inject({ method: 'POST', url: '/local/schools', payload: { schoolName: 'Escola Beta' } });
    expect(added.statusCode, added.body).toBe(201);
    const schoolId = (added.json() as { schoolId: string }).schoolId;
    expect((await run('/cadastrar-turma', [String(year), '6º A', 'pular', 'pular', 'Ciências'], schoolId)).saved).toBe(true);

    const typed = await dialog('/excluir escola', [], schoolId);
    expect(typed.reply).toContain('Escola: **Escola Beta**');
    expect(typed.prompt?.field).toBe('typedName');
    const confirm = await send('escola beta', typed.sessionId, schoolId);
    expect(confirm.reply).toContain('1 turma');
    expect((await send('sim', confirm.sessionId, schoolId)).saved).toBe(true);

    const profile = localProfileSchema.parse((await app.inject({ method: 'GET', url: '/local/profile' })).json());
    expect(profile.schools.map((s) => s.name)).toEqual(['Escola Alfa Modelo']);
    expect(await rows<{ name: string }>(sql`select name from classes order by name`)).toEqual([{ name: '7º C' }]);
    expect(await rows(sql`select id from subjects where name = 'Ciências'`)).toEqual([]);
  });
});
