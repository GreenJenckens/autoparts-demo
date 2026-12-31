import type { Env } from '@autopartsdemo/config';
import type { CookieSerializeOptions } from '@fastify/cookie';

/** Имя cookie с CSRF-токеном (double-submit): читается JS, сравнивается по заголовку. */
export const CSRF_COOKIE_NAME = 'csrf_token';
/** Заголовок, в котором SPA присылает CSRF-токен для небезопасных методов. */
export const CSRF_HEADER_NAME = 'x-csrf-token';
/** Безопасные методы не требуют CSRF-проверки. */
export const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

function secureFlag(env: Env): boolean {
  return env.NODE_ENV === 'production';
}

/** Опции cookie сессии: HttpOnly, SameSite=Lax, Secure только в production, Path=/. */
export function sessionCookieOptions(env: Env, expiresAt?: Date): CookieSerializeOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureFlag(env),
    path: '/',
    ...(expiresAt === undefined
      ? {}
      : {
          expires: expiresAt,
          maxAge: Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
        }),
  };
}

/** Опции CSRF-cookie: намеренно НЕ HttpOnly — SPA читает токен и шлёт в заголовке. */
export function csrfCookieOptions(env: Env): CookieSerializeOptions {
  return {
    httpOnly: false,
    sameSite: 'lax',
    secure: secureFlag(env),
    path: '/',
  };
}


/** Cookie сессии покупателя сайта: отдельный контур, HttpOnly. */
export const SITE_SESSION_COOKIE_NAME = 'site_session';
/** Cookie CSRF сайта: читается JS, double-submit через заголовок. */
export const SITE_CSRF_COOKIE_NAME = 'site_csrf';
export const SITE_CSRF_HEADER_NAME = 'x-site-csrf-token';

export function siteSessionCookieOptions(env: Env, expiresAt: Date): CookieSerializeOptions {
  return sessionCookieOptions(env, expiresAt);
}

export function siteCsrfCookieOptions(env: Env): CookieSerializeOptions {
  return csrfCookieOptions(env);
}

export function clearSiteSessionCookie(env: Env): CookieSerializeOptions {
  return { ...sessionCookieOptions(env), expires: new Date(0), maxAge: 0 };
}

export function clearSiteCsrfCookie(env: Env): CookieSerializeOptions {
  return { ...csrfCookieOptions(env), expires: new Date(0), maxAge: 0 };
}
