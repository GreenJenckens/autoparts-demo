/** Локальная дата магазина (Etc/GMT-6) в формате YYYY-MM-DD для occurred_at. */
export function todayDemoCity(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Etc/GMT-6',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Проверка формата даты YYYY-MM-DD. */
export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** Проверка реальной календарной даты (2026-13-01 — не дата). */
export function isRealIsoDate(value: string): boolean {
  if (!isIsoDate(value)) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);

  if (year === undefined || month === undefined || day === undefined) {
    return false;
  }

  const date = new Date(Date.UTC(year, month - 1, day));

  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** Etc/GMT-6 — постоянный UTC+6 (переходов на летнее время нет). */
export const DEMO_CITY_UTC_OFFSET = '+06:00';

/** Начало дня YYYY-MM-DD по Etc/GMT-6 (для фильтров timestamptz). */
export function demoCityDayStart(date: string): Date {
  return new Date(`${date}T00:00:00${DEMO_CITY_UTC_OFFSET}`);
}

/** Начало следующего дня по Etc/GMT-6 — эксклюзивная граница периода. */
export function demoCityDayEndExclusive(date: string): Date {
  return new Date(demoCityDayStart(date).getTime() + 24 * 60 * 60 * 1000);
}

/** Прибавляет дни к дате YYYY-MM-DD (по календарю Etc/GMT-6). */
export function addDaysIso(date: string, days: number): string {
  const base = new Date(`${date}T12:00:00${DEMO_CITY_UTC_OFFSET}`);
  base.setUTCDate(base.getUTCDate() + days);

  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Etc/GMT-6',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(base);
}

/** Длина периода включительно в календарных днях: from=to → 1. */
export function inclusiveDays(from: string, to: string): number {
  const diff = demoCityDayStart(to).getTime() - demoCityDayStart(from).getTime();

  return Math.floor(diff / (24 * 60 * 60 * 1000)) + 1;
}

/** Человеческая подпись даты YYYY-MM-DD → DD.MM.YYYY. */
export function demoCityDateLabel(date: string): string {
  const [year, month, day] = date.split('-');

  return year === undefined || month === undefined || day === undefined
    ? date
    : `${day}.${month}.${year}`;
}
