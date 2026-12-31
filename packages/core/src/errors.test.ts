import { describe, expect, it } from 'vitest';

import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
  ValidationError,
} from './errors.js';

describe('AppError', () => {
  it('несёт код, статус и сообщение и остаётся Error', () => {
    const error = new AppError('TEAPOT', 'Я чайник', 418);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
    expect(error.code).toBe('TEAPOT');
    expect(error.statusCode).toBe(418);
    expect(error.message).toBe('Я чайник');
  });

  it('сохраняет cause для диагностики', () => {
    const cause = new Error('внутренняя причина');
    const error = new AppError('INTERNAL_ERROR', 'Сбой', 500, { cause });

    expect(error.cause).toBe(cause);
  });
});

describe('подклассы AppError', () => {
  it('UnauthorizedError → 401 UNAUTHORIZED', () => {
    const error = new UnauthorizedError();
    expect(error).toBeInstanceOf(AppError);
    expect(error.code).toBe('UNAUTHORIZED');
    expect(error.statusCode).toBe(401);
    expect(error.message).toBe('Требуется авторизация');
    expect(new UnauthorizedError('Неверный email или пароль').message).toBe('Неверный email или пароль');
  });

  it('ForbiddenError → 403 FORBIDDEN', () => {
    const error = new ForbiddenError();
    expect(error.name).toBe('ForbiddenError');
    expect(error.code).toBe('FORBIDDEN');
    expect(error.statusCode).toBe(403);
  });

  it('NotFoundError → 404 NOT_FOUND', () => {
    const error = new NotFoundError();
    expect(error.name).toBe('NotFoundError');
    expect(error.code).toBe('NOT_FOUND');
    expect(error.statusCode).toBe(404);
  });

  it('ConflictError → 409 CONFLICT', () => {
    const error = new ConflictError();
    expect(error.name).toBe('ConflictError');
    expect(error.code).toBe('CONFLICT');
    expect(error.statusCode).toBe(409);
  });

  it('ValidationError → 400 VALIDATION_ERROR', () => {
    const error = new ValidationError();
    expect(error.name).toBe('ValidationError');
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(error.statusCode).toBe(400);
  });
});
