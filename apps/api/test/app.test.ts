import {
  apiErrorBodySchema,
  healthResponseSchema,
  readinessResponseSchema,
} from '@planejai/shared';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app';
import { InvalidEnvironmentError, loadEnv, resolveDataDir } from '../src/config/env';
import type { DatabaseConnection } from '../src/db/client';
import { defaultHomeDir } from '../src/runtime/paths';
import { ConflictError } from '../src/shared/errors';

const baseEnv = { NODE_ENV: 'test' };

let app: FastifyInstance | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('loadEnv', () => {
  it('aplica valores padrão', () => {
    const env = loadEnv(baseEnv);
    expect(env.PORT).toBe(3333);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:5173']);
  });

  it('separa múltiplas origens de CORS', () => {
    const env = loadEnv({ ...baseEnv, CORS_ORIGINS: 'http://a.com, https://b.com' });
    expect(env.CORS_ORIGINS).toEqual(['http://a.com', 'https://b.com']);
  });

  it('escuta só no próprio computador por padrão', () => {
    expect(loadEnv(baseEnv).HOST).toBe('127.0.0.1');
  });

  it('trata PLANEJAI_DATA_DIR vazio como não definido', () => {
    expect(loadEnv({ ...baseEnv, PLANEJAI_DATA_DIR: '' }).PLANEJAI_DATA_DIR).toBeUndefined();
  });

  it('falha com variáveis inválidas', () => {
    expect(() => loadEnv({ ...baseEnv, PORT: 'abc' })).toThrow(InvalidEnvironmentError);
    expect(() => loadEnv({ ...baseEnv, CORS_ORIGINS: 'não-é-url' })).toThrow(
      InvalidEnvironmentError,
    );
  });
});

describe('resolveDataDir', () => {
  it('não abre banco nos testes quando a pasta não é informada', () => {
    expect(resolveDataDir(loadEnv(baseEnv))).toBeUndefined();
    expect(resolveDataDir(loadEnv({ ...baseEnv, PLANEJAI_DATA_DIR: '' }))).toBeUndefined();
  });

  it('usa a pasta padrão do PlanejAI fora dos testes', () => {
    const expected = join(defaultHomeDir(), 'dados');
    expect(resolveDataDir(loadEnv({ NODE_ENV: 'production' }))).toBe(expected);
    expect(resolveDataDir(loadEnv({ NODE_ENV: 'development' }))).toBe(expected);
  });

  it('respeita PLANEJAI_DATA_DIR (em qualquer ambiente), como caminho absoluto', () => {
    expect(resolveDataDir(loadEnv({ ...baseEnv, PLANEJAI_DATA_DIR: 'dados-teste' }))).toBe(
      resolve('dados-teste'),
    );
    const absolute = resolve('pasta', 'do', 'banco');
    expect(resolveDataDir(loadEnv({ NODE_ENV: 'production', PLANEJAI_DATA_DIR: absolute }))).toBe(
      absolute,
    );
  });
});

describe('GET /health', () => {
  it('responde com o contrato compartilhado e x-request-id', async () => {
    app = await buildApp(loadEnv(baseEnv));
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(healthResponseSchema.parse(response.json()).environment).toBe('test');
    expect(response.headers['x-request-id']).toBeTypeOf('string');
  });

  it('propaga o x-request-id recebido', async () => {
    app = await buildApp(loadEnv(baseEnv));
    const response = await app.inject({
      method: 'GET',
      url: '/health',
      headers: { 'x-request-id': 'req-123' },
    });
    expect(response.headers['x-request-id']).toBe('req-123');
  });
});

describe('GET /health/ready', () => {
  const fakeDatabase = (ping: () => Promise<void>) =>
    ({ ping, close: async () => undefined }) as unknown as DatabaseConnection;

  it('responde 503 quando o banco não está configurado', async () => {
    app = await buildApp(loadEnv(baseEnv));
    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(readinessResponseSchema.parse(response.json()).checks.database).toBe('not_configured');
  });

  it('responde 503 quando o banco não responde', async () => {
    app = await buildApp(loadEnv(baseEnv), {
      database: fakeDatabase(async () => {
        throw new Error('connection refused');
      }),
    });
    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(readinessResponseSchema.parse(response.json())).toMatchObject({
      status: 'unavailable',
      checks: { database: 'down' },
    });
  });

  it('responde 200 quando o banco responde', async () => {
    app = await buildApp(loadEnv(baseEnv), { database: fakeDatabase(async () => undefined) });
    const response = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(200);
    expect(readinessResponseSchema.parse(response.json()).status).toBe('ready');
  });
});

describe('tratamento centralizado de erros', () => {
  it('retorna 404 padronizado para rota inexistente', async () => {
    app = await buildApp(loadEnv(baseEnv));
    const response = await app.inject({ method: 'GET', url: '/nao-existe' });

    expect(response.statusCode).toBe(404);
    const body = apiErrorBodySchema.parse(response.json());
    expect(body.error.code).toBe('NOT_FOUND');
    expect(body.error.requestId).toBeTypeOf('string');
  });

  it('converte ZodError em 400 VALIDATION_ERROR com detalhes', async () => {
    app = await buildApp(loadEnv(baseEnv));
    app.post('/__test/zod', async (request) =>
      z.object({ name: z.string().min(2) }).parse(request.body),
    );

    const response = await app.inject({
      method: 'POST',
      url: '/__test/zod',
      payload: { name: 'a' },
    });

    expect(response.statusCode).toBe(400);
    const body = apiErrorBodySchema.parse(response.json());
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.details).toEqual([{ path: 'name', message: expect.any(String) }]);
  });

  it('respeita status e código de AppError', async () => {
    app = await buildApp(loadEnv(baseEnv));
    app.get('/__test/conflict', async () => {
      throw new ConflictError('Nota já lançada.');
    });

    const response = await app.inject({ method: 'GET', url: '/__test/conflict' });

    expect(response.statusCode).toBe(409);
    expect(apiErrorBodySchema.parse(response.json()).error).toMatchObject({
      code: 'CONFLICT',
      message: 'Nota já lançada.',
    });
  });

  it('esconde detalhes de erros inesperados', async () => {
    app = await buildApp(loadEnv(baseEnv));
    app.get('/__test/crash', async () => {
      throw new Error('senha do banco: 123');
    });

    const response = await app.inject({ method: 'GET', url: '/__test/crash' });

    expect(response.statusCode).toBe(500);
    const body = apiErrorBodySchema.parse(response.json());
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).not.toContain('senha');
  });

  it('converte violação de unicidade do Postgres (embrulhada pelo Drizzle) em 409', async () => {
    app = await buildApp(loadEnv(baseEnv));
    app.get('/__test/unique', async () => {
      throw Object.assign(new Error('Failed query: insert into ...'), {
        cause: Object.assign(new Error('duplicate key value'), {
          code: '23505',
          constraint_name: 'attendances_lesson_student_unique',
        }),
      });
    });

    const response = await app.inject({ method: 'GET', url: '/__test/unique' });

    expect(response.statusCode).toBe(409);
    const body = apiErrorBodySchema.parse(response.json());
    expect(body.error.code).toBe('CONFLICT');
    expect(body.error.message).not.toContain('insert');
    expect(body.error.details).toEqual({ constraint: 'attendances_lesson_student_unique' });
  });

  it('repassa a mensagem amigável de triggers conhecidos e esconde a de CHECKs genéricos', async () => {
    app = await buildApp(loadEnv(baseEnv));
    const pgError = (constraint: string, message: string) =>
      Object.assign(new Error(message), { code: '23514', constraint_name: constraint });
    app.get('/__test/trigger', async () => {
      throw pgError('grades_score_max_check', 'Nota 11 maior que a nota máxima da avaliação (10).');
    });
    app.get('/__test/check', async () => {
      throw pgError('grades_score_non_negative', 'new row violates check constraint');
    });

    const trigger = apiErrorBodySchema.parse(
      (await app.inject({ method: 'GET', url: '/__test/trigger' })).json(),
    );
    expect(trigger.error).toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Nota 11 maior que a nota máxima da avaliação (10).',
    });

    const check = apiErrorBodySchema.parse(
      (await app.inject({ method: 'GET', url: '/__test/check' })).json(),
    );
    expect(check.error.message).toBe('Os dados violam uma regra de validação.');
  });

  it('retorna 400 para JSON malformado', async () => {
    app = await buildApp(loadEnv(baseEnv));
    app.post('/__test/echo', async (request) => request.body);

    const response = await app.inject({
      method: 'POST',
      url: '/__test/echo',
      headers: { 'content-type': 'application/json' },
      payload: '{ invalido',
    });

    expect(response.statusCode).toBe(400);
    expect(apiErrorBodySchema.parse(response.json()).error.code).toBe('BAD_REQUEST');
  });
});

describe('rate limit', () => {
  it('retorna 429 padronizado ao exceder o limite', async () => {
    app = await buildApp(loadEnv({ ...baseEnv, RATE_LIMIT_MAX: '2' }));
    app.get('/__test/limited', async () => ({ ok: true }));

    await app.inject({ method: 'GET', url: '/__test/limited' });
    await app.inject({ method: 'GET', url: '/__test/limited' });
    const response = await app.inject({ method: 'GET', url: '/__test/limited' });

    expect(response.statusCode).toBe(429);
    expect(apiErrorBodySchema.parse(response.json()).error.code).toBe('RATE_LIMITED');
  });
});
