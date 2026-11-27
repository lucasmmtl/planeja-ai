import { commandResponseSchema, localProfileSchema, localSchoolResponseSchema } from '@planejai/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import { createDatabase, type DatabaseConnection } from '../../src/db/client';

/** Instalação nova (sem seed): primeiro acesso, escolas e escola em foco nos comandos. */
describe('instalação local (PGlite em memória, sem dados)', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;

  const post = async (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
  const command = async (text: string, extra: { sessionId?: string | null; schoolId?: string | null } = {}) => {
    const response = await post('/demo/commands', { text, ...extra });
    expect(response.statusCode).toBe(200);
    return commandResponseSchema.parse(response.json());
  };

  beforeAll(async () => {
    connection = await createDatabase();
    app = await buildApp(loadEnv({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }), { database: connection });
  });

  afterAll(async () => {
    await app?.close();
    await connection?.close();
  });

  it('começa sem professor e bloqueia comandos até o cadastro inicial', async () => {
    const profile = localProfileSchema.parse((await app.inject({ method: 'GET', url: '/local/profile' })).json());
    expect(profile).toEqual({ configured: false, teacher: null, schools: [] });
    expect((await post('/demo/commands', { text: '/ajuda' })).statusCode).toBe(409);
    expect((await post('/local/schools', { schoolName: 'Escola X' })).statusCode).toBe(409);
  });

  let schoolA: string;
  let schoolB: string;

  it('cadastro inicial cria o professor e a primeira escola', async () => {
    const response = await post('/local/setup', { fullName: 'Professora Exemplo', schoolName: 'Escola Alfa', state: 'sp' });
    expect(response.statusCode).toBe(201);
    const profile = localProfileSchema.parse(response.json());
    expect(profile.teacher?.fullName).toBe('Professora Exemplo');
    expect(profile.schools.map((s) => s.name)).toEqual(['Escola Alfa']);
    schoolA = profile.schools[0]!.id;
    expect((await post('/local/setup', { fullName: 'Outra', schoolName: 'Outra' })).statusCode).toBe(409);
  });

  it('adiciona outra escola e recusa nome repetido (sem acento/caixa)', async () => {
    const response = await post('/local/schools', { schoolName: 'Colégio Beta', network: 'estadual' });
    expect(response.statusCode).toBe(201);
    const result = localSchoolResponseSchema.parse(response.json());
    schoolB = result.schoolId;
    expect(result.profile.schools.map((s) => s.name)).toEqual(['Colégio Beta', 'Escola Alfa']);

    const duplicate = await post('/local/schools', { schoolName: '  colegio   BETA ' });
    expect(duplicate.statusCode).toBe(409);
  });

  it('com a escola escolhida no topo, /cadastrar-turma não pergunta a escola', async () => {
    const first = await command('/cadastrar-turma', { schoolId: schoolB });
    expect(first.reply).toContain('Escola: **Colégio Beta**');
    expect(first.prompt?.field).toBe('schoolYear');

    let current = first;
    for (const answer of ['2026', '8º A', 'pular', 'pular', 'Ciências', 'sim']) {
      current = await command(answer, { sessionId: current.sessionId, schoolId: schoolB });
    }
    expect(current.saved).toBe(true);
  });

  it('sem escola escolhida (todas), /cadastrar-turma pergunta a escola', async () => {
    const response = await command('/cadastrar-turma');
    expect(response.prompt?.field).toBe('school');
    await command('/cancelar', { sessionId: response.sessionId });
  });

  it('/cadastrar-alunos só oferece turmas da escola em foco', async () => {
    const inA = await command('/cadastrar-alunos', { schoolId: schoolA });
    expect(inA.status).toBe('cancelled');
    expect(inA.reply).toContain('nesta escola');

    const inB = await command('/cadastrar-alunos', { schoolId: schoolB });
    expect(inB.reply).toContain('8º A');
    await command('/cancelar', { sessionId: inB.sessionId });
  });

  it('o assistente sem IA responde só com os dados da escola em foco', async () => {
    const ask = async (schoolId: string | null) =>
      (await post('/demo/chat', { messages: [{ role: 'user', content: 'quantas turmas eu tenho?' }], schoolId })).json() as { reply: string };
    expect((await ask(schoolB)).reply).toContain('8º A');
    expect((await ask(schoolA)).reply).not.toContain('8º A');
  });
});
