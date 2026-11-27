/**
 * Códigos SQLSTATE usados pela aplicação.
 * https://www.postgresql.org/docs/current/errcodes-appendix.html
 */
export const PG_ERROR = {
  UNIQUE_VIOLATION: '23505',
  FOREIGN_KEY_VIOLATION: '23503',
  CHECK_VIOLATION: '23514',
  NOT_NULL_VIOLATION: '23502',
  INVALID_TEXT_REPRESENTATION: '22P02',
} as const;

export interface PgErrorInfo {
  code: string;
  constraint?: string;
  message: string;
}

/**
 * Extrai o erro do Postgres, inclusive quando o Drizzle o embrulha
 * (`DrizzleQueryError.cause`). Retorna `undefined` se não for erro de banco.
 */
export function getPgError(error: unknown): PgErrorInfo | undefined {
  let current: unknown = error;

  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    const candidate = current as {
      code?: unknown;
      constraint_name?: unknown;
      constraint?: unknown;
      message?: unknown;
      cause?: unknown;
    };

    if (typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/.test(candidate.code)) {
      const constraint = candidate.constraint_name ?? candidate.constraint;
      return {
        code: candidate.code,
        message: typeof candidate.message === 'string' ? candidate.message : '',
        ...(typeof constraint === 'string' ? { constraint } : {}),
      };
    }
    current = candidate.cause;
  }

  return undefined;
}
