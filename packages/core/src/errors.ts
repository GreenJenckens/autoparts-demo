/** Базовый класс прикладных ошибок API. */
export interface AppErrorOptions {
  readonly cause?: unknown;
}

export class AppError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(code: string, message: string, statusCode: number, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

/** 401 — нет действующей сессии или неверные учётные данные. */
export class UnauthorizedError extends AppError {
  constructor(message = 'Требуется авторизация', options: AppErrorOptions = {}) {
    super('UNAUTHORIZED', message, 401, options);
    this.name = 'UnauthorizedError';
  }
}

/** 403 — аутентификация есть, права нет (или не пройден CSRF). */
export class ForbiddenError extends AppError {
  constructor(message = 'Недостаточно прав', options: AppErrorOptions = {}) {
    super('FORBIDDEN', message, 403, options);
    this.name = 'ForbiddenError';
  }
}

/** 404 — объект не найден или не принадлежит компании пользователя. */
export class NotFoundError extends AppError {
  constructor(message = 'Объект не найден', options: AppErrorOptions = {}) {
    super('NOT_FOUND', message, 404, options);
    this.name = 'NotFoundError';
  }
}

/** 409 — конфликт состояния (повторная настройка, дубль email). */
export class ConflictError extends AppError {
  constructor(message = 'Конфликт состояния', options: AppErrorOptions = {}) {
    super('CONFLICT', message, 409, options);
    this.name = 'ConflictError';
  }
}

/** 400 — данные запроса не прошли валидацию. */
export class ValidationError extends AppError {
  constructor(message = 'Некорректные данные запроса', options: AppErrorOptions = {}) {
    super('VALIDATION_ERROR', message, 400, options);
    this.name = 'ValidationError';
  }
}
