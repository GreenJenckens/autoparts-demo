import { Status } from '@autopartsdemo/ui'

/**
 * Фолбэк для лениво загружаемых маршрутов: пока чанк раздела грузится,
 * пользователь видит честное состояние «загружаем» в стиле дизайн-системы,
 * а не пустой экран и не мгновенный переход с миганием.
 *
 * Оболочка (навигация, шапка) остаётся на месте — грузится только содержимое.
 */
export function RouteFallback({ title = 'Загружаем раздел…' }: { title?: string }) {
  return (
    <div className="py-6" data-route-loading="">
      <Status kind="loading" compact title={title} description="Это займёт пару секунд: навигация и данные останутся на месте." />
    </div>
  )
}
