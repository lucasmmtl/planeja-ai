import type { ErrorCode } from '@planejai/shared';

/**
 * Erro de domínio com status HTTP e código estável.
 * Mensagens são exibidas ao professor; por isso ficam em português
 * e nunca devem conter detalhes internos (SQL, stack, IDs de outros usuários).
 */
export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Requisição inválida.', details?: unknown) {
    super('BAD_REQUEST', message, 400, details);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Autenticação necessária.') {
    super('UNAUTHORIZED', message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Você não tem permissão para acessar este recurso.') {
    super('FORBIDDEN', message, 403);
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Recurso não encontrado.') {
    super('NOT_FOUND', message, 404);
  }
}

export class ConflictError extends AppError {
  constructor(message = 'Conflito com o estado atual do recurso.', details?: unknown) {
    super('CONFLICT', message, 409, details);
  }
}

export class RateLimitError extends AppError {
  constructor(message = 'Muitas requisições. Tente novamente em instantes.', details?: unknown) {
    super('RATE_LIMITED', message, 429, details);
  }
}

export class UpstreamError extends AppError {
  constructor(message = 'Serviço externo indisponível no momento.', details?: unknown) {
    super('UPSTREAM_ERROR', message, 502, details);
  }
}
