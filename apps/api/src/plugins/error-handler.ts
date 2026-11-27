import type { ApiErrorBody, ErrorCode, ValidationIssue } from '@planejai/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { getPgError, PG_ERROR, type PgErrorInfo } from '../db/pg-errors';
import { AppError } from '../shared/errors';

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
};

function toValidationIssues(error: ZodError): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

function send(
  reply: FastifyReply,
  request: FastifyRequest,
  statusCode: number,
  error: Omit<ApiErrorBody['error'], 'requestId'>,
): FastifyReply {
  const body: ApiErrorBody = { error: { ...error, requestId: request.id } };
  return reply.status(statusCode).send(body);
}

/** Constraints validadas por trigger cujas mensagens já são amigáveis (pt-BR, sem detalhes internos). */
const FRIENDLY_TRIGGER_CONSTRAINTS = new Set([
  'grades_score_max_check',
  'enrollments_same_school_check',
  'teaching_assignments_same_school_check',
]);

/**
 * Converte violações de integridade em respostas 4xx. Os serviços devem validar
 * antes e lançar AppError com mensagem específica; isto é a última linha de defesa
 * (ex.: corrida entre duas requisições que passam na validação ao mesmo tempo).
 */
function mapPgError(
  pg: PgErrorInfo,
): { statusCode: number; code: ErrorCode; message: string } | undefined {
  switch (pg.code) {
    case PG_ERROR.UNIQUE_VIOLATION:
      return {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'Já existe um registro com esses dados.',
      };
    case PG_ERROR.FOREIGN_KEY_VIOLATION:
      return {
        statusCode: 409,
        code: 'CONFLICT',
        message: 'O registro está vinculado a outro registro inexistente ou em uso.',
      };
    case PG_ERROR.CHECK_VIOLATION:
    case PG_ERROR.NOT_NULL_VIOLATION:
      return {
        statusCode: 400,
        code: 'BAD_REQUEST',
        message:
          pg.constraint && FRIENDLY_TRIGGER_CONSTRAINTS.has(pg.constraint)
            ? pg.message
            : 'Os dados violam uma regra de validação.',
      };
    case PG_ERROR.INVALID_TEXT_REPRESENTATION:
      return { statusCode: 400, code: 'BAD_REQUEST', message: 'Valor em formato inválido.' };
    default:
      return undefined;
  }
}

/** Extrai statusCode de erros nativos do Fastify e de plugins (ex.: body muito grande, JSON inválido). */
function getStatusCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'statusCode' in error) {
    const { statusCode } = error as { statusCode: unknown };
    if (typeof statusCode === 'number') return statusCode;
  }
  return undefined;
}

/**
 * Tratamento centralizado de erros. Registrado direto na instância raiz
 * (sem encapsulamento) para valer em todas as rotas.
 */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return send(reply, request, 400, {
        code: 'VALIDATION_ERROR',
        message: 'Os dados enviados são inválidos.',
        details: toValidationIssues(error),
      });
    }

    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error }, 'application error');
      }
      return send(reply, request, error.statusCode, {
        code: error.code,
        message: error.message,
        ...(error.details !== undefined ? { details: error.details } : {}),
      });
    }

    const pgError = getPgError(error);
    const mapped = pgError ? mapPgError(pgError) : undefined;
    if (pgError && mapped) {
      request.log.warn(
        { pgCode: pgError.code, constraint: pgError.constraint },
        'integrity violation',
      );
      return send(reply, request, mapped.statusCode, {
        code: mapped.code,
        message: mapped.message,
        ...(pgError.constraint ? { details: { constraint: pgError.constraint } } : {}),
      });
    }

    const statusCode = getStatusCode(error);
    if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
      return send(reply, request, statusCode, {
        code: STATUS_TO_CODE[statusCode] ?? 'BAD_REQUEST',
        message: error instanceof Error ? error.message : 'Requisição inválida.',
      });
    }

    request.log.error({ err: error }, 'unhandled error');
    return send(reply, request, 500, {
      code: 'INTERNAL_ERROR',
      message: 'Ocorreu um erro interno. Tente novamente mais tarde.',
    });
  });

  app.setNotFoundHandler((request, reply) =>
    send(reply, request, 404, {
      code: 'NOT_FOUND',
      message: `Rota ${request.method} ${request.url} não encontrada.`,
    }),
  );
}
