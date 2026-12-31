/**
 * Production-загрузчик аналогов FAPI для оригинального OEM-номера ИИ-подбора.
 *
 * Полностью повторяет путь проценки:
 * - FAPI-клиент всегда резолвится per-company через `fapiClientFor({db, fapi}, companyId)`
 *   (сохранённый секрет компании имеет приоритет над fallback);
 * - затем `loadFapiForSearch({db, fapi}, {companyId, requestId, article, brand})` БЕЗ
 *   `inferred` — по умолчанию inferred=true (слабые кроссы включены, кэш-ключ без #INFERRED0).
 *
 * Ошибки наружу не пробрасываются: блокировка/исключение превращаются в безопасный
 * FapiSearchOutcome для группы analogGroups (подбор не падает из-за FAPI).
 */
import type { FapiSearchOutcome } from '../quotes.js';
import { loadFapiForSearch } from '../quotes.js';
import { fapiClientFor } from '../../lib/fapi-runtime.js';
import type { AiAnalogsLoader } from './selection.js';
import type { AiToolkitOptions } from './toolkit.js';

/** Заглушка, когда БД/загрузчик недоступны: аналоги честно blocked_external, без сети/кредитов. */
export function createUnavailableAiAnalogsLoader(): AiAnalogsLoader {
  return async ({ article }) => ({
    status: 'blocked_external',
    items: [],
    sourceItems: [],
    article,
    reason: 'FAPI не настроен',
  });
}

/**
 * Production-загрузчик аналогов FAPI (как в проценке). Без БД кэш/ledger невозможны —
 * возвращается blocked_external (маршруты в этом случае также передают заглушку).
 */
export function createAiAnalogsLoader(
  options: Pick<AiToolkitOptions, 'db' | 'fapi' | 'companyId'>,
): AiAnalogsLoader {
  const { db, fapi, companyId } = options;
  if (db === undefined) return createUnavailableAiAnalogsLoader();

  return async ({ brand, article, requestId }): Promise<FapiSearchOutcome> => {
    const client = await fapiClientFor(
      {
        ...(fapi === undefined ? {} : { fapi }),
        db,
      },
      companyId,
    );
    // ВАЖНО: inferred не передаём — loadFapiForSearch трактует отсутствие как true
    // (как в проценке); inferred=false дал бы отдельный кэш-ключ #INFERRED0 и отсекал слабые кроссы.
    return loadFapiForSearch({ db, fapi: client }, { companyId, requestId, article, brand });
  };
}
