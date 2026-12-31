import { useEffect, useState } from 'react'

/**
 * Местные дата/время оболочки: реальные часы браузера, обновление в начале
 * каждой минуты. График смен в CRM пока не ведётся, поэтому «смена» — это
 * только часть суток по местному времени, без выдуманных номеров и часов.
 */

export type DayPeriod = 'утро' | 'день' | 'вечер' | 'ночь'

export interface ShellClockFormat {
  /** «16.12» */
  date: string
  /** «20:45» */
  time: string
  /** «16.12.2026» */
  fullDate: string
  timeZone: string
  period: DayPeriod
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function dayPeriodForHour(hour: number): DayPeriod {
  if (hour >= 5 && hour < 12) {
    return 'утро'
  }
  if (hour >= 12 && hour < 17) {
    return 'день'
  }
  if (hour >= 17 && hour < 23) {
    return 'вечер'
  }
  return 'ночь'
}

/** Смещение местного времени от UTC: «UTC+6», «UTC-3», «UTC+5:30». */
export function formatUtcOffset(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const hours = Math.floor(abs / 60)
  const minutes = abs % 60
  return minutes === 0 ? `UTC${sign}${hours}` : `UTC${sign}${hours}:${pad2(minutes)}`
}

export function formatShellClock(now: Date): ShellClockFormat {
  const day = pad2(now.getDate())
  const month = pad2(now.getMonth() + 1)
  return {
    date: `${day}.${month}`,
    time: `${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
    fullDate: `${day}.${month}.${now.getFullYear()}`,
    timeZone: formatUtcOffset(now),
    period: dayPeriodForHour(now.getHours()),
  }
}

/** Тикает на границе минуты; используется в мачте, футере и листе «Ещё». */
export function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    let timer: number | undefined
    const schedule = (): void => {
      const delay = 60_000 - (Date.now() % 60_000) + 50
      timer = window.setTimeout(() => {
        setNow(new Date())
        schedule()
      }, delay)
    }
    schedule()
    return () => {
      if (timer !== undefined) {
        window.clearTimeout(timer)
      }
    }
  }, [])

  return now
}
