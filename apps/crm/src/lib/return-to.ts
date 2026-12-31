/**
 * Возврат на защищённый адрес после входа (audit defect: переход на защищённую
 * ссылку не сохранял исходный адрес и успешный вход вёл на обзор).
 *
 * Храним только внутренний путь; внешние и protocol-relative адреса
 * отбрасываются, чтобы не получить open redirect после логина.
 */
const RETURN_TO_KEY = 'autopartsdemo:returnTo'

/** Внутренний путь, на который безопасно вернуться после входа. */
export function isSafeReturnPath(path: string | null | undefined): path is string {
  return Boolean(path && path.startsWith('/') && !path.startsWith('//') && !/[\\\u0000-\u001f\u007f]/.test(path))
}

/** Запомнить адрес, с которого пользователя отправили на /login. */
export function saveReturnTo(path: string): void {
  try {
    if (isSafeReturnPath(path)) sessionStorage.setItem(RETURN_TO_KEY, path)
  } catch {
    // sessionStorage может быть недоступен (приватный режим) — вернёмся на /.
  }
}

/** Прочитать и очистить сохранённый адрес; при сомнении — безопасный «/». */
export function consumeReturnTo(): string {
  try {
    const saved = sessionStorage.getItem(RETURN_TO_KEY)
    sessionStorage.removeItem(RETURN_TO_KEY)
    if (isSafeReturnPath(saved)) return saved
  } catch {
    // sessionStorage может быть недоступен — безопасный дефолт.
  }
  return '/'
}
