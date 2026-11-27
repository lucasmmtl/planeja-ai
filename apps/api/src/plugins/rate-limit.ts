import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance } from 'fastify';
import type { Env } from '../config/env';
import { RateLimitError } from '../shared/errors';

/**
 * Limite global por IP, proteção básica contra abuso.
 * Na etapa de autenticação, as rotas de chat ganham limite por usuário
 * e quota diária de tokens do Gemini.
 */
export async function registerRateLimit(app: FastifyInstance, env: Env): Promise<void> {
  await app.register(rateLimit, {
    global: true,
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW,
    // O objeto retornado é lançado e cai no error handler central.
    errorResponseBuilder: (_request, context) =>
      new RateLimitError(`Muitas requisições. Tente novamente em ${context.after}.`, {
        retryAfterMs: context.ttl,
      }),
  });
}
