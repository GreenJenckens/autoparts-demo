/**
 * @autopartsdemo/ui — дизайн-система «Демо».
 *
 * Экспортируется только исходный код (ESM/TSX) + CSS-токены:
 * - `styles.css` — палитра light/dark, радиусы, тени, база, reduced-motion;
 * - `theme.ts` — режимы light|dark|auto, resolveTheme/applyTheme/initTheme;
 * - компоненты — Button, Input, Card, Field, Status, Badge, DemoLogo.
 *
 * Потребитель обязан импортировать `@autopartsdemo/ui/styles.css` в свою точку входа
 * (Tailwind 4 `@import`), иначе токены не применятся.
 */

export { cn } from './lib/cn'
export {
  DAY_END_HOUR,
  DAY_START_HOUR,
  THEME_MODES,
  THEME_STORAGE_KEY,
  applyTheme,
  getCurrentHour,
  initTheme,
  isThemeMode,
  readStoredTheme,
  resolveTheme,
  writeStoredTheme,
  type ApplyThemeOptions,
  type ResolvedTheme,
  type ThemeMode,
} from './theme'

export { Badge, badgeVariants, type BadgeProps } from './components/Badge'
export { Button, buttonVariants, type ButtonProps } from './components/Button'
export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  type CardProps,
  type CardTitleProps,
} from './components/Card'
export { Field, type FieldProps } from './components/Field'
export { Input, type InputProps } from './components/Input'
export { DemoLogo, DemoMark, type DemoLogoProps, type DemoMarkProps } from './components/DemoLogo'
export { Status, type StatusKind, type StatusProps } from './components/Status'
