/** Hero экрана ИИ-подбора: тот же сигнальный язык, что у остальных экранов CRM v2. */
export function AiSelectionHero() {
  return (
    <header className="crm-ai-hero">
      <div className="crm-ai-hero__main">
        <p className="crm-ai-hero__kicker">
          <span className="crm-ai-hero__tick" aria-hidden="true" />
          Продажи · ИИ-подбор
        </p>
        <h1 className="crm-ai-hero__title">ИИ-подбор запчастей</h1>
        <p className="crm-ai-hero__lede">
          DeepSeek Flash 4.1 по VIN или фото СТС. Цены и наличие — только из подтверждённых офферов поставщиков;
          розница предварительная (+14% к закупке сайта), для точной проценки откройте “Проверить в проценке”.
        </p>
      </div>

      <aside
        className="crm-ai-hero__rate"
        aria-label="Розница предварительная: плюс 14 процентов к закупке сайта"
      >
        <span className="crm-ai-hero__rate-tick" aria-hidden="true" />
        <span className="crm-ai-hero__rate-value">+14%</span>
        <span className="crm-ai-hero__rate-label">предварительная розница к закупке сайта</span>
      </aside>
    </header>
  )
}
