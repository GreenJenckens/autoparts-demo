import { AppError } from '@autopartsdemo/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

interface ErrorEnvelope {
  error: {
    code: string;
    message: string;
    requestId: string;
    issues?: unknown[];
  };
}

function envelope(code: string, message: string, requestId: string, issues?: unknown[]): ErrorEnvelope {
  return { error: { code, message, requestId, ...(issues === undefined ? {} : { issues }) } };
}

function codeForStatus(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return 'BAD_REQUEST';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 429:
      return 'RATE_LIMITED';
    default:
      return 'HTTP_ERROR';
  }
}

function messageForStatus(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return 'Некорректный запрос';
    case 413:
      return 'Слишком большой запрос';
    case 429:
      return 'Слишком много запросов. Попробуйте позже.';
    default:
      return 'Запрос не может быть обработан';
  }
}

function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  issues?: unknown[],
): void {
  void reply.code(statusCode).send(envelope(code, message, request.id, issues));
}

/**
 * Единый формат ошибки контракта:
 * `{ "error": { "code": "...", "message": "...", "requestId": "..." } }`.
 * Внутренние детали (стек, SQL, причины) наружу не отдаются.
 */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof AppError) {
      const issues = (error as { issues?: unknown }).issues;
      sendError(
        request,
        reply,
        error.statusCode,
        error.code,
        error.message,
        Array.isArray(issues) ? issues : undefined,
      );
      return;
    }

    if (error instanceof ZodError) {
      sendError(request, reply, 400, 'VALIDATION_ERROR', 'Некорректные данные запроса');
      return;
    }

    if (typeof error === 'object' && error !== null && 'statusCode' in error) {
      const statusCode = (error as { statusCode?: unknown }).statusCode;

      if (typeof statusCode === 'number') {
        if (statusCode === 429) {
          sendError(request, reply, 429, 'RATE_LIMITED', messageForStatus(429));
          return;
        }

        if (statusCode >= 400 && statusCode < 500) {
          sendError(request, reply, statusCode, codeForStatus(statusCode), messageForStatus(statusCode));
          return;
        }
      }
    }

    request.log.error({ err: error }, 'Необработанная ошибка запроса');
    sendError(request, reply, 500, 'INTERNAL_ERROR', 'Внутренняя ошибка сервера');
  });

  app.setNotFoundHandler((request, reply) => {
    sendError(request, reply, 404, 'NOT_FOUND', `Маршрут ${request.method} ${request.url} не найден`);
  });
}
