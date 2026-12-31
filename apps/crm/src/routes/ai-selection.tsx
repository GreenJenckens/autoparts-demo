import { RequirePermission } from '../components/RequirePermission'
import { AiSelectionPage as AiSelectionScreen } from '../features/ai-selection/AiSelectionPage'

/** Маршрут /ai-selection: доступен только ролям с правом чтения каталога. */
export function AiSelectionPage() {
  return (
    <RequirePermission permission="catalog:read">
      <AiSelectionScreen />
    </RequirePermission>
  )
}
