import type { HealthResponse, ReadinessResponse } from '@planejai/shared';
import type { FastifyInstance } from 'fastify';
import type { Env } from '../../config/env';
import type { DatabaseConnection } from '../../db/client';

interface HealthRoutesOptions {
  env: Env;
  database?: DatabaseConnection;
}

export async function healthRoutes(
  app: FastifyInstance,
  options: HealthRoutesOptions,
): Promise<void> {
  const { env, database } = options;

  /** Liveness: o processo está de pé (não depende do banco). */
  app.get('/health', { config: { rateLimit: false } }, async (): Promise<HealthResponse> => ({
    status: 'ok',
    service: 'planejai-api',
    version: env.APP_VERSION,
    environment: env.NODE_ENV,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  }));

  /** Readiness: o banco responde. Usado pelo Cloud Run antes de enviar tráfego. */
  app.get('/health/ready', { config: { rateLimit: false } }, async (request, reply) => {
    let databaseStatus: ReadinessResponse['checks']['database'] = 'not_configured';

    if (database) {
      try {
        await database.ping();
        databaseStatus = 'up';
      } catch (error) {
        request.log.error({ err: error }, 'database readiness check failed');
        databaseStatus = 'down';
      }
    }

    const body: ReadinessResponse = {
      status: databaseStatus === 'up' ? 'ready' : 'unavailable',
      checks: { database: databaseStatus },
      timestamp: new Date().toISOString(),
    };
    return reply.status(databaseStatus === 'up' ? 200 : 503).send(body);
  });
}
