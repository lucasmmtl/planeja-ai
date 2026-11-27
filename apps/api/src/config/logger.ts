import type { FastifyServerOptions } from 'fastify';
import type { Env } from './env';

/**
 * Campos que nunca podem aparecer em logs.
 * Dados pessoais de alunos (menores de idade) também não devem ser logados:
 * os serviços registram apenas IDs, nunca nomes ou conteúdo de mensagens.
 */
const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.apiKey',
  '*.content',
];

export function buildLoggerOptions(env: Env): FastifyServerOptions['logger'] {
  if (env.NODE_ENV === 'test') {
    return false;
  }

  return {
    level: env.LOG_LEVEL,
    redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
    ...(env.NODE_ENV === 'development'
      ? {
          transport: {
            target: 'pino-pretty',
            options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
          },
        }
      : {}),
  };
}
