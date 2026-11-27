import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { resolveDataDir, type Env } from './config/env';
import { buildLoggerOptions } from './config/logger';
import { createDatabase, type DatabaseConnection } from './db/client';
import { createAiService, type AiService } from './modules/ai/ai-service';
import { createGeminiClient, type GeminiClient } from './modules/ai/gemini';
import { commandRoutes } from './modules/commands/commands.routes';
import { demoRoutes } from './modules/demo/demo.routes';
import { healthRoutes } from './modules/health/health.routes';
import { createLocalProfileService } from './modules/local/local-profile';
import { localRoutes } from './modules/local/local.routes';
import { webRoutes } from './modules/web/web.routes';
import { registerErrorHandling } from './plugins/error-handler';
import { registerRateLimit } from './plugins/rate-limit';
import type { Resources } from './runtime/resources';
import { createSecretBox, parseEncryptionKey } from './shared/secret-box';

export interface AppDependencies {
  /** Injetável nos testes. Se omitido, abre o banco local em `PLANEJAI_DATA_DIR` (quando houver). */
  database?: DatabaseConnection;
  /** Injetável nos testes (servidor falso do Gemini). */
  gemini?: GeminiClient;
  /** Migrations, binários do banco e (no executável) o frontend. Padrão: arquivos do repositório. */
  resources?: Resources;
  /** Serve o frontend compilado (`web/`) na mesma origem da API. Usado pelo executável. */
  serveWeb?: boolean;
  /** Testes: fixa o professor em vez de usar o perfil cadastrado no computador. */
  teacherId?: string;
}

/** IA só fica disponível com a chave de criptografia configurada (as chaves dos professores ficam cifradas). */
function buildAiService(env: Env, gemini?: GeminiClient): AiService | null {
  if (!env.CREDENTIALS_ENCRYPTION_KEY) return null;
  return createAiService({
    secretBox: createSecretBox(parseEncryptionKey(env.CREDENTIALS_ENCRYPTION_KEY)),
    gemini: gemini ?? createGeminiClient({ baseUrl: env.GEMINI_API_BASE_URL }),
    ...(env.GEMINI_MODEL ? { preferredModel: env.GEMINI_MODEL } : {}),
  });
}

/**
 * Monta a aplicação sem iniciar o servidor.
 * Separar de `server.ts` permite testar com `app.inject()` sem abrir porta.
 */
export async function buildApp(env: Env, deps: AppDependencies = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: buildLoggerOptions(env),
    genReqId: (request) => {
      const incoming = request.headers['x-request-id'];
      return typeof incoming === 'string' && incoming.length <= 128 ? incoming : randomUUID();
    },
    requestIdHeader: false,
    bodyLimit: 1024 * 1024,
  });

  registerErrorHandling(app);

  // A aplicação só fecha o banco que ela mesma abriu; o injetado pertence a quem injetou.
  const dataDir = resolveDataDir(env);
  const database =
    deps.database ??
    (dataDir ? await createDatabase({ dataDir, ...(deps.resources ? { resources: deps.resources } : {}) }) : undefined);
  if (database && !deps.database) {
    app.addHook('onClose', async () => {
      await database.close();
    });
  }

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });

  await app.register(helmet, {
    // HSTS faria o navegador exigir https em 127.0.0.1, que serve só http.
    strictTransportSecurity: false,
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
  });
  await app.register(cors, {
    origin: env.CORS_ORIGINS,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  await registerRateLimit(app, env);

  await app.register(healthRoutes, { env, ...(database ? { database } : {}) });

  // Sem login: a API só escuta em 127.0.0.1 (ver HOST), então só este computador acessa.
  if (database) {
    const profiles = createLocalProfileService(database.db, deps.teacherId);
    await app.register(localRoutes, { profiles });
    await app.register(demoRoutes, { database });
    await app.register(commandRoutes, { database, profiles, ai: buildAiService(env, deps.gemini), debug: env.NODE_ENV === 'development' });
  }

  if (deps.serveWeb && deps.resources) {
    await app.register(webRoutes, { resources: deps.resources });
  }

  return app;
}
