import { Badge, Button, Card, CardContent, CardHeader, CardTitle, Status } from '@autopartsdemo/ui'
import { Link } from '@tanstack/react-router'
import { CheckCircle2, Info } from 'lucide-react'

import { PageHeader } from './PageHeader'

export interface StubPageProps {
  title: string
  description: string
  /** ID строк матрицы реализации, которым соответствует раздел. */
  matrixIds: readonly string[]
  /** Что именно появится в разделе (из матрицы/ТЗ), без обещаний сроков. */
  planned: readonly string[]
  /** Уточнение для состояния «пусто». */
  note?: string
}

/**
 * Экран-заглушка честного вида: раздел ещё не реализован.
 * Не показывает фиктивных данных, «успешных» интеграций или демо-KPI.
 */
export function StubPage({ title, description, matrixIds, planned, note }: StubPageProps) {
  return (
    <div>
      <PageHeader
        title={title}
        description={description}
        badge={
          <Badge tone="warning" dot>
            В разработке
          </Badge>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
        <Card>
          <CardContent className="pt-5 sm:pt-6">
            <Status
              kind="empty"
              className="border-0 bg-transparent shadow-none"
              title="Раздел в разработке"
              description={
                note ??
                'Экран появится в следующем срезе. Пока здесь нет данных: раздел не подключён к API и бизнес-логике.'
              }
              meta={
                <span className="flex flex-wrap items-center justify-center gap-1.5">
                  <span>ID функций:</span>
                  {matrixIds.map((id) => (
                    <Badge key={id} tone="outline" className="font-mono">
                      {id}
                    </Badge>
                  ))}
                </span>
              }
              actions={
                <Button asChild variant="secondary">
                  <Link to="/">Вернуться на Смену</Link>
                </Button>
              }
            />
          </CardContent>
        </Card>

        <Card tone="muted">
          <CardHeader>
            <CardTitle as="h3">Что появится</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="flex flex-col gap-2.5">
              {planned.map((item) => (
                <li key={item} className="flex items-start gap-2 text-sm leading-relaxed text-text">
                  <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>

      <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-muted">
        <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span>
          Экран-заглушка. Данные не отображаются, потому что раздел ещё не реализован; демонстрационных значений и
          «успешных» интеграций здесь нет.
        </span>
      </p>
    </div>
  )
}
