import { hash, verify, type Options } from '@node-rs/argon2';

/** Algorithm.Argon2id = 2: const enum нельзя импортировать при verbatimModuleSyntax. */
const ARGON2ID_ALGORITHM = 2;

/**
 * Хэш-пустышка для выравнивания времени ответа: если email не найден,
 * логин всё равно выполняет Argon2-проверку и не раскрывает существование
 * пользователя по времени ответа. Пароль-пустышка не используется.
 */
export const DUMMY_PASSWORD_HASH =
  '$argon2id$v=19$m=19456,t=2,p=1$35aHsN4q8pPDZempzDRV+A$Jr3DSv6mNkV32TejxW1vxXVvRx4lIuh4s5q8FMbhRTo';

/** Параметры Argon2id по рекомендациям OWASP (19 MiB, t=2, p=1). */
const ARGON2_OPTIONS: Options = {
  algorithm: ARGON2ID_ALGORITHM as Options['algorithm'],
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

export async function hashPassword(plain: string): Promise<string> {
  return hash(plain, ARGON2_OPTIONS);
}

/** Проверяет пароль. Битый хэш — «неверный пароль», без падения сервера. */
export async function verifyPassword(passwordHash: string, plain: string): Promise<boolean> {
  try {
    return await verify(passwordHash, plain);
  } catch {
    return false;
  }
}
