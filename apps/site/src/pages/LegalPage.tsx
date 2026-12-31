/** Fictional pages for local portfolio demonstration; not legal documents. */
function DemoNotice({ title }: { title: string }) {
  return (
    <main className="legal-page" aria-label={title}>
      <h1>{title}</h1>
      <p><strong>Демонстрационная версия AutoParts Demo.</strong></p>
      <p>Это вымышленный учебный магазин. Нет действующего продавца, реального оформления заказов,
        доставки или оплаты. Не вводите реальные персональные или платёжные данные.</p>
      <p>Перед коммерческим использованием владелец собственного развертывания должен самостоятельно
        подготовить применимые документы и политику обработки данных.</p>
    </main>
  )
}
export function PrivacyPage() {
  return <DemoNotice title="Демонстрационная политика конфиденциальности" />
}
export function OfferPage() {
  return <DemoNotice title="Демонстрационные условия использования" />
}
