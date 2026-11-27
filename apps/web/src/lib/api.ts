import { apiErrorBodySchema, type ErrorCode } from '@planejai/shared';
import type { z } from 'zod';
import { clientEnv } from './env';

export class ApiError extends Error {
  constructor(
    public readonly code: ErrorCode | 'NETWORK_ERROR' | 'INVALID_RESPONSE',
    message: string,
    public readonly status: number,
    public readonly requestId?: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Cliente HTTP tipado. Toda resposta é validada com o schema Zod
 * compartilhado, então divergências entre API e frontend aparecem na hora.
 */
export async function apiFetch<TSchema extends z.ZodType>(
  path: string,
  schema: TSchema,
  init: RequestInit = {},
): Promise<z.infer<TSchema>> {
  let response: Response;
  try {
    response = await fetch(`${clientEnv.apiUrl}${path}`, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
  } catch {
    throw new ApiError('NETWORK_ERROR', 'Não foi possível conectar ao servidor.', 0);
  }

  const payload: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const parsedError = apiErrorBodySchema.safeParse(payload);
    if (parsedError.success) {
      const { code, message, requestId, details } = parsedError.data.error;
      throw new ApiError(code, message, response.status, requestId, details);
    }
    throw new ApiError('INTERNAL_ERROR', 'Erro inesperado do servidor.', response.status);
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new ApiError('INVALID_RESPONSE', 'Resposta do servidor em formato inesperado.', response.status);
  }
  return parsed.data;
}
