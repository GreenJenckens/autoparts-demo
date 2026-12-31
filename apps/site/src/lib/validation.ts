export const PASSWORD_MIN_LENGTH = 10
export const PASSWORD_MAX_LENGTH = 200

export type FieldErrors<K extends string> = Partial<Record<K, string>>

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u

export function validateEmail(value: string): string | null {
  const email = value.trim()
  if (email.length === 0) return 'Укажите email'
  if (email.length > 200) return 'Email — не длиннее 200 символов'
  if (!EMAIL_RE.test(email)) return 'Похоже, это не email'
  return null
}

export function validatePhone(value: string): string | null {
  const phone = value.trim()
  if (phone.length === 0) return 'Укажите телефон'
  if (!/^[+()\d\s-]{10,30}$/u.test(phone)) return 'Телефон: только цифры, пробелы, +, скобки и дефис'
  const digits = phone.replace(/\D/gu, '')
  if (digits.length < 10 || digits.length > 15) return 'Телефон: 10–15 цифр'
  return null
}

export function validatePassword(value: string): string | null {
  if (value.length < PASSWORD_MIN_LENGTH) return `Пароль — минимум ${PASSWORD_MIN_LENGTH} символов`
  if (value.length > PASSWORD_MAX_LENGTH) return `Пароль — не длиннее ${PASSWORD_MAX_LENGTH} символов`
  return null
}

export interface RegisterValues {
  firstName: string
  lastName: string
  email: string
  phone: string
  password: string
  consent: boolean
}

export function validateRegisterForm(values: RegisterValues): FieldErrors<keyof RegisterValues> {
  const errors: FieldErrors<keyof RegisterValues> = {}
  const first = values.firstName.trim()
  const last = values.lastName.trim()
  if (first.length === 0) errors.firstName = 'Укажите имя'
  else if (first.length > 100) errors.firstName = 'Имя — не длиннее 100 символов'
  if (last.length === 0) errors.lastName = 'Укажите фамилию'
  else if (last.length > 100) errors.lastName = 'Фамилия — не длиннее 100 символов'
  const email = validateEmail(values.email)
  if (email) errors.email = email
  const phone = validatePhone(values.phone)
  if (phone) errors.phone = phone
  const password = validatePassword(values.password)
  if (password) errors.password = password
  if (!values.consent) errors.consent = 'Подтвердите согласие с офертой и обработкой персональных данных'
  return errors
}

export interface LoginValues {
  email: string
  password: string
}

export function validateLoginForm(values: LoginValues): FieldErrors<keyof LoginValues> {
  const errors: FieldErrors<keyof LoginValues> = {}
  const email = validateEmail(values.email)
  if (email) errors.email = email
  if (values.password.length === 0) errors.password = 'Укажите пароль'
  return errors
}

export interface ResetPasswordValues {
  password: string
  confirmPassword: string
}

export function validateResetPasswordForm(values: ResetPasswordValues): FieldErrors<keyof ResetPasswordValues> {
  const errors: FieldErrors<keyof ResetPasswordValues> = {}
  const password = validatePassword(values.password)
  if (password) errors.password = password
  if (values.confirmPassword !== values.password) errors.confirmPassword = 'Пароли не совпадают'
  return errors
}

export function validateEmailForm(email: string): string | null {
  return validateEmail(email)
}
