import type { PhotoSource, PhotoSupplierProvider } from './types';

export interface PhotoSearchEngineProvider {
  readonly id: 'google' | 'yandex';
  readonly source: PhotoSource;
  searchUrl(brand: string, article: string): string;
}

/**
 * Реестр сайтов поставщиков. ROSSKO включён по умолчанию, остальные — через
 * env AVITO_PHOTO_SUPPLIER_<ID>_SEARCH_URL с шаблоном {brand}/{article}.
 * Если сайт не настроен — провайдер не вызывается (честный not_found без сети).
 */
const SUPPLIER_IDS = ['rossko', 'voskhod', 'forum', 'atrust', 'tiss', 'megaros', 'unicon'] as const;

const DEFAULT_TEMPLATES: Readonly<Record<string, string | null>> = {
  rossko: 'https://www.rossko.ru/search?text={article}',
  voskhod: null,
  forum: null,
  atrust: null,
  tiss: null,
  megaros: null,
  unicon: null,
};

function applyTemplate(template: string, brand: string, article: string): string {
  return template
    .replaceAll('{brand}', encodeURIComponent(brand))
    .replaceAll('{article}', encodeURIComponent(article));
}

export function createSupplierPhotoProviders(
  env: NodeJS.ProcessEnv = process.env,
): PhotoSupplierProvider[] {
  const providers: PhotoSupplierProvider[] = [];
  for (const id of SUPPLIER_IDS) {
    const envKey = `AVITO_PHOTO_SUPPLIER_${id.toUpperCase()}_SEARCH_URL`;
    const configured = env[envKey]?.trim() ?? '';
    const template = configured.length > 0 ? configured : (DEFAULT_TEMPLATES[id] ?? null);
    if (template === null || !/^https:\/\//u.test(template)) continue;
    const source = `supplier:${id}` as const;
    providers.push({
      id,
      source,
      searchUrl(brand: string, article: string): string {
        return applyTemplate(template, brand, article);
      },
    });
  }
  return providers;
}

// Yandex первым: Google с серверных IP обычно отдаёт капчу/таймауты,
// и его 15-секундное ожидание на каждой паре замедляло прогрев в разы.
export const SEARCH_ENGINE_PROVIDERS: readonly PhotoSearchEngineProvider[] = [
  {
    id: 'yandex',
    source: 'yandex',
    searchUrl(brand: string, article: string): string {
      return `https://yandex.ru/images/search?text=${encodeURIComponent(`${brand} ${article}`)}`;
    },
  },
  {
    id: 'google',
    source: 'google',
    searchUrl(brand: string, article: string): string {
      return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(`${brand} ${article}`)}`;
    },
  },
];
