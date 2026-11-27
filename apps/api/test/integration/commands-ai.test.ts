import { randomBytes } from 'node:crypto';
import { commandResponseSchema, type CommandResponse } from '@planejai/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app';
import { loadEnv } from '../../src/config/env';
import type { DatabaseConnection } from '../../src/db/client';
import { queryRows } from '../../src/db/query';
import { aiCredentials, aiUsage } from '../../src/db/schema';
import { GeminiError, type GeminiClient } from '../../src/modules/ai/gemini';
import { connectTestDatabase, SEED } from './helpers';

/** Chaves FICTÍCIAS: o Gemini aqui é um dublê, nada sai da máquina. */
const GOOD_KEY = 'AIzaFicticiaValida_0123456789abcdefghij';
const BAD_KEY = 'AIzaFicticiaRecusada_0123456789abcdefgh';

describe('/configurar-ia, /pesquisar e /remover-chave-ia (PGlite em memória)', () => {
  let connection: DatabaseConnection;
  let app: FastifyInstance;
  const sessionIds: string[] = [];
  const calls: { apiKey: string; model: string; system: string; prompt: string }[] = [];
  /** Modelos que o dublê responde como sobrecarregados (503). */
  const busyModels = new Set<string>();

  const fakeGemini: GeminiClient = {
    async listModels(apiKey) {
      if (apiKey !== GOOD_KEY) throw new GeminiError('invalid_key', 'recusada');
      return [
        { id: 'gemini-3.5-flash', methods: ['generateContent'] },
        { id: 'gemini-3.7-flash', methods: ['generateContent'] },
        { id: 'gemini-3.8-flash-preview', methods: ['generateContent'] },
      ];
    },
    async generate(apiKey, model, input) {
      calls.push({ apiKey, model, system: input.system, prompt: input.prompt });
      if (busyModels.has(model)) throw new GeminiError('busy', 'sobrecarregado', 'HTTP 503 · UNAVAILABLE · high demand');
      return { text: '### Ideias\n\n- Pizza das frações', inputTokens: 12, outputTokens: 30, truncated: false };
    },
  };

  async function send(text: string, sessionId?: string | null): Promise<CommandResponse> {
    const response = await app.inject({ method: 'POST', url: '/demo/commands', payload: { text, sessionId } });
    expect(response.statusCode).toBe(200);
    const body = commandResponseSchema.parse(response.json());
    if (body.sessionId) sessionIds.push(body.sessionId);
    return body;
  }

  const byBruno = and(eq(aiCredentials.userId, SEED.teacherBruno), eq(aiCredentials.provider, 'gemini'));

  beforeAll(async () => {
    connection = await connectTestDatabase();
    app = await buildApp(
      loadEnv({
        NODE_ENV: 'development',
        LOG_LEVEL: 'silent',
        CREDENTIALS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      }),
      { database: connection, gemini: fakeGemini, teacherId: SEED.teacherBruno },
    );
  });

  afterAll(async () => {
    // O banco injetado não é fechado pelo app.
    await app?.close();
    await connection?.close();
  });

  it('sem chave, /pesquisar orienta a usar /configurar-ia e não chama o Gemini', async () => {
    const reply = await send('/pesquisar ideias sobre frações');
    expect(reply.status).toBe('idle');
    expect(reply.reply).toContain('/configurar-ia');
    expect(reply.suggestions).toEqual(['/configurar-ia']);
    expect(calls).toHaveLength(0);
  });

  it('mostra o passo a passo, valida a chave e guarda só o texto cifrado', async () => {
    const start = await send('/configurar-ia');
    expect(start.reply).toContain('aistudio.google.com');
    expect(start.reply).toContain('Create API key');
    expect(start.prompt).toMatchObject({ field: 'apiKey', secret: true });
    const sid = start.sessionId;

    const notKey = await send('minha chave é essa aqui', sid);
    expect(notKey.reply).toContain('não parece uma chave');

    const refused = await send(BAD_KEY, sid);
    expect(refused.prompt?.field).toBe('apiKey');
    expect(refused.reply).toContain('O Google recusou essa chave');

    const saved = await send(GOOD_KEY, sid);
    expect(saved.status).toBe('completed');
    expect(saved.reply).toContain(`••••${GOOD_KEY.slice(-4)}`);
    expect(saved.reply).toContain('gemini-3.7-flash'); // Flash estável mais recente (ignora preview)
    expect(saved.reply).not.toContain(GOOD_KEY);
    expect(saved.suggestions).toEqual(['/pesquisar']);

    const [row] = await connection.db.select().from(aiCredentials).where(byBruno);
    expect(row).toMatchObject({ keyLast4: GOOD_KEY.slice(-4), model: 'gemini-3.7-flash' });
    expect(row!.encryptedKey).not.toContain(GOOD_KEY);
    expect(row!.encryptedKey.startsWith('v1.')).toBe(true);

    // A chave em texto puro não fica em lugar nenhum do banco.
    const [leak] = await queryRows<{ n: number }>(connection.db, sql`
      select count(*)::int as n from command_sessions
       where id in (${sql.join(sessionIds.map((id) => sql`${id}::uuid`), sql`, `)})
         and (data::text like ${'%' + GOOD_KEY + '%'} or coalesce(result::text, '') like ${'%' + GOOD_KEY + '%'})
    `);
    expect(leak!.n).toBe(0);
  });

  it('/pesquisar usa a chave decifrada, o modelo salvo e registra os tokens', async () => {
    const answer = await send('/pesquisar ideias de atividade sobre frações para o 7º ano');
    expect(answer.status).toBe('completed');
    expect(answer.reply).toContain('Pizza das frações');
    expect(answer.reply).toContain('`gemini-3.7-flash`');
    expect(answer.tools).toEqual([{ name: 'gemini', label: 'Consultou o Gemini', summary: '42 tokens' }]);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ apiKey: GOOD_KEY, model: 'gemini-3.7-flash', prompt: 'ideias de atividade sobre frações para o 7º ano' });
    expect(calls[0]!.system).toContain('português do Brasil');

    // Sem pergunta junto: o comando pergunta e responde em seguida.
    const ask = await send('/pesquisar');
    expect(ask.prompt?.field).toBe('question');
    await send('como avaliar leitura no 2º ano?', ask.sessionId);
    expect(calls).toHaveLength(2);

    const [usage] = await connection.db.select().from(aiUsage).where(eq(aiUsage.userId, SEED.teacherBruno));
    expect(usage!.requests).toBe(2);
    expect(usage!.inputTokens).toBe(24);
  });

  it('quando o modelo cadastrado está sobrecarregado, responde com outro e avisa', async () => {
    try {
      // 1) O 3.7 (cadastrado) está sobrecarregado: o 3.5 responde e o 3.7 entra em pausa.
      busyModels.add('gemini-3.7-flash');
      const answer = await send('/pesquisar plano de aula sobre ecossistemas');
      expect(answer.status).toBe('completed');
      expect(answer.reply).toContain('Pizza das frações');
      expect(answer.reply).toContain('Gemini (`gemini-3.5-flash`), porque o `gemini-3.7-flash` estava sobrecarregado');

      // 2) Próxima pergunta vai direto ao 3.5, sem esperar de novo pelo 3.7 (em pausa).
      busyModels.clear();
      let before = calls.length;
      const quick = await send('/pesquisar mais uma pergunta');
      expect(quick.status).toBe('completed');
      expect(calls.slice(before).map((c) => c.model)).toEqual(['gemini-3.5-flash']);

      // 3) Agora o 3.5 também sobrecarrega: mensagem clara, e o 3.7 (em pausa) nem é tentado.
      busyModels.add('gemini-3.5-flash');
      before = calls.length;
      const down = await send('/pesquisar outra pergunta qualquer');
      expect(down.status).toBe('cancelled');
      expect(down.reply).toContain('muita demanda');
      expect(down.reply).toContain('modelos tentados: gemini-3.5-flash');
      expect(down.reply).toContain('em pausa: gemini-3.7-flash');
      expect(down.suggestions).toEqual(['/pesquisar']);
      expect(calls.slice(before).map((c) => c.model)).toEqual(['gemini-3.5-flash']);
    } finally {
      busyModels.clear();
    }
    // O modelo cadastrado não muda por causa de uma sobrecarga passageira.
    const [row] = await connection.db.select({ model: aiCredentials.model }).from(aiCredentials).where(byBruno);
    expect(row!.model).toBe('gemini-3.7-flash');
  });

  it('/remover-chave-ia pede confirmação e apaga a chave', async () => {
    const start = await send('/remover-chave-ia');
    expect(start.status).toBe('confirming');
    expect(start.confirmation?.summary).toContain(`••••${GOOD_KEY.slice(-4)}`);
    const done = await send('Confirmar', start.sessionId);
    expect(done.status).toBe('completed');
    expect(await connection.db.select().from(aiCredentials).where(byBruno)).toEqual([]);

    const again = await send('/pesquisar teste');
    expect(again.reply).toContain('/configurar-ia');
  });

  it('sem CREDENTIALS_ENCRYPTION_KEY no servidor, explica que a IA não está habilitada', async () => {
    const plain = await buildApp(loadEnv({ NODE_ENV: 'development', LOG_LEVEL: 'silent' }), {
      database: connection,
      gemini: fakeGemini,
      teacherId: SEED.teacherBruno,
    });
    try {
      const response = await plain.inject({ method: 'POST', url: '/demo/commands', payload: { text: '/configurar-ia' } });
      expect(response.json().reply).toContain('CREDENTIALS_ENCRYPTION_KEY');
    } finally {
      await plain.close();
    }
  });
});
