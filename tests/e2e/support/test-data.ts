/**
 * Общие тестовые данные и адреса для Playwright.
 * Только синтетические значения — никаких реальных сотрудников/паролей.
 */

export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:3001/api/v1'
export const CRM_URL = process.env.CRM_URL ?? 'http://127.0.0.1:5173'
export const SITE_URL = process.env.SITE_URL ?? 'http://127.0.0.1:5174'

/**
 * Владелец, которым Playwright заполняет пустую БД, чтобы экраны CRM
 * были в «нормальном» состоянии (компания существует).
 * Пароль соответствует контракту среза 1 и не является секретом.
 */
export const TEST_OWNER = {
  companyName: 'ООО «AutoParts Demo Тест»',
  userName: 'Тестовый Владелец',
  email: 'owner.e2e@autoparts-demo.invalid',
  password: 'E2e-Test-Pass-12345',
} as const

export type TestOwner = typeof TEST_OWNER
