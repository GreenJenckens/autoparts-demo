export { authStepHref, siteReturnTarget } from '@autopartsdemo/core/site-return'

const titles: Record<string, string> = {
  '/catalog': 'Каталог запчастей', '/catalog/search': 'Поиск по артикулу', '/vehicle': 'ИИ-подбор',
  '/ai-selection': 'ИИ-подбор', '/account': 'Личный кабинет', '/cart': 'Корзина', '/checkout': 'Оформление заказа',
  '/login': 'Вход', '/register': 'Регистрация', '/reset': 'Сброс пароля', '/privacy': 'Политика конфиденциальности',
  '/offer': 'Публичная оферта', '/payment/return': 'Проверка оплаты', '/payment/fail': 'Оплата не завершена',
}
export function siteTitle(pathname: string): string {
  if (pathname === '/') return 'AutoParts Demo — автозапчасти в Примероград'
  const section = titles[pathname] ?? (pathname.startsWith('/catalog/part/') ? 'Карточка детали' :
    pathname.startsWith('/verify/') ? 'Подтверждение email' : pathname.startsWith('/reset/') ? 'Новый пароль' : 'Страница не найдена')
  return section + ' · AutoParts Demo'
}
