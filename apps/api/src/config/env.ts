import { join, resolve } from 'node:path';
import { z } from 'zod';
import { defaultHomeDir } from '../runtime/paths';

/** `VAR=` vazio no .env (como no .env.example) conta como não definida. */
const emptyAsUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema);

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** Só o próprio computador acessa: o sistema não tem login. */
    HOST: z.string().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3333),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    APP_VERSION: z.string().default(process.env.npm_package_version ?? '0.0.0'),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5173')
      .transform((value) =>
        value
          .split(',')
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0),
      )
      .pipe(z.array(z.url()).min(1, 'Informe ao menos uma origem em CORS_ORIGINS.')),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
    RATE_LIMIT_WINDOW: z.string().min(1).default('1 minute'),
    /**
     * Pasta onde o banco local (PGlite) grava os dados. Padrão: `C:\PlanejAI\dados`
     * (ver `resolveDataDir`). Nunca aponte dois processos ao mesmo tempo para a
     * mesma pasta (ex.: `npm run dev` e o executável).
     */
    PLANEJAI_DATA_DIR: emptyAsUndefined(z.string().min(1).optional()),
    /**
     * 32 bytes em base64 para criptografar as chaves de IA dos professores.
     * Sem ela, /configurar-ia e /pesquisar ficam indisponíveis. Nunca versione.
     */
    CREDENTIALS_ENCRYPTION_KEY: emptyAsUndefined(
      z.string().refine((value) => Buffer.from(value, 'base64').length === 32, 'Use 32 bytes em base64.').optional(),
    ),
    /** Fixa o modelo do Gemini. Se omitido, usa o Flash estável mais recente disponível para a chave. */
    GEMINI_MODEL: emptyAsUndefined(z.string().regex(/^[a-z0-9.\-]+$/).optional()),
    GEMINI_API_BASE_URL: z.url().default('https://generativelanguage.googleapis.com/v1beta'),
  });

export type Env = z.infer<typeof envSchema>;

/**
 * Pasta do banco. Testes unitários (`NODE_ENV=test`) rodam sem banco, a não ser
 * que a pasta seja informada; os demais ambientes usam `C:\PlanejAI\dados` por padrão.
 */
export function resolveDataDir(env: Env): string | undefined {
  if (env.PLANEJAI_DATA_DIR) return resolve(env.PLANEJAI_DATA_DIR);
  return env.NODE_ENV === 'test' ? undefined : join(defaultHomeDir(), 'dados');
}

export class InvalidEnvironmentError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Variáveis de ambiente inválidas:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'InvalidEnvironmentError';
  }
}

/**
 * Valida as variáveis de ambiente. Falha rápido na inicialização
 * em vez de quebrar em tempo de execução com configuração incompleta.
 */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const issues = result.error.issues.map(
      (issue) => `${issue.path.join('.') || '(raiz)'}: ${issue.message}`,
    );
    throw new InvalidEnvironmentError(issues);
  }

  return result.data;
}
