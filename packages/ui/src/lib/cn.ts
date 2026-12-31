import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Склейка классов «Демоа»: clsx собирает условные классы,
 * tailwind-merge убирает конфликтующие утилиты (последний вариант побеждает).
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
