import type { PhotoTrust } from './types';

/** Домены, откуда фото брать нельзя (агрегаторы, маркетплейсы, соцсети, конкуренты). */
export const DENY_DOMAINS: readonly string[] = [
  'avito.ru', 'auto.ru', 'drom.ru', 'drive2.ru', 'exist.ru', 'emex.ru', 'autodoc.ru',
  'ozon.ru', 'wildberries.ru', 'market.yandex.ru', 'aliexpress.com', 'aliexpress.ru',
  'alibaba.com', 'partkom.ru', 'vk.com', 'ok.ru', 'instagram.com', 'youtube.com',
  'avtogur.ru', 'avtoto.ru', 'zzap.ru', 'ak-emex.ru', 'autopiter.ru',
];

/** Сайты поставщиков: доверенный источник (поставщик подтвердил права). */
export const SUPPLIER_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  rossko: ['rossko.ru'],
  voskhod: ['voskhod.ru', 'v-avto.ru'],
  forum: ['forum-auto.ru'],
  atrust: ['a-trast.ru'],
  tiss: ['tiss.ru'],
  megaros: ['megaros.ru', 'abcp.ru'],
  unicon: ['unicon.ru'],
  armtek: ['armtek.ru'],
};

/** Официальные сайты производителей: максимальный приоритет. */
export const MANUFACTURER_DOMAINS: Readonly<Record<string, readonly string[]>> = {
  MANN: ['mann-filter.com'], 'MANN-FILTER': ['mann-filter.com'],
  BOSCH: ['bosch-automotive.com'], MAHLE: ['mahle-aftermarket.com'], DENSO: ['denso-am.ru', 'denso.com'],
  NGK: ['ngkntk.ru', 'ngkntk.com'], SACHS: ['sachs.com', 'zf.com'], LEMFORDER: ['zf.com', 'lemforder.com'],
  ZF: ['zf.com'], LUK: ['schaeffler.com'], INA: ['schaeffler.com'], FAG: ['schaeffler.com'],
  SCHAEFFLER: ['schaeffler.com'], GATES: ['gates.com'], CONTITECH: ['contitech.com'],
  SKF: ['skf.com'], SNR: ['snr.com'], FEBI: ['febi.com'], 'BLUE PRINT': ['blueprint.com'],
  BLUEPRINT: ['blueprint.com'], MEYLE: ['meyle.com'], TRW: ['trwaftermarket.com'],
  BREMBO: ['brembo.com'], ATE: ['ate.com'], TEXTAR: ['textar.com'], 'VICTOR REINZ': ['victorreinz.com'],
  ELRING: ['elring.com'], KOLBENSCHMIDT: ['kolbenschmidt.com'], PIERBURG: ['pierburg.com'],
  HELLA: ['hella.com'], VALEO: ['valeo.com'], 'MAGNETI MARELLI': ['magnetimarelli.com'],
  DAYCO: ['dayco.com'], GRAF: ['graf.com'], KAMOKA: ['kamoka.com'], TRIALLI: ['trialli.ru'],
};

export interface PhotoDomainDecision {
  readonly domain: string;
  readonly trust: PhotoTrust;
  readonly denied: boolean;
}

function normalizeBrandKey(brand: string): string {
  return brand.normalize('NFC').trim().toUpperCase();
}

function matches(domain: string, candidate: string): boolean {
  return domain === candidate || domain.endsWith(`.${candidate}`);
}

export function domainOf(url: string | null): string | null {
  try {
    const host = new URL(url ?? '').hostname.toLowerCase();
    return host.length > 0 ? host : null;
  } catch {
    return null;
  }
}

/** Политика домена: deny > manufacturer > supplier > external. */
export function classifyDomain(domain: string, brand = ''): PhotoDomainDecision {
  const host = domain.trim().toLowerCase();
  if (DENY_DOMAINS.some((denied) => matches(host, denied))) {
    return { domain: host, trust: 'external', denied: true };
  }
  const manufacturerDomains = MANUFACTURER_DOMAINS[normalizeBrandKey(brand)] ?? [];
  if (manufacturerDomains.some((trusted) => matches(host, trusted))) {
    return { domain: host, trust: 'manufacturer', denied: false };
  }
  const supplierDomains = Object.values(SUPPLIER_DOMAINS).flat();
  if (supplierDomains.some((trusted) => matches(host, trusted))) {
    return { domain: host, trust: 'supplier', denied: false };
  }
  return { domain: host, trust: 'external', denied: false };
}

/** Оценка картинки и страницы, с которой она взята: deny важнее trust. */
export function evaluatePhotoUrl(
  imageUrl: string,
  pageUrl: string,
  brand: string,
): PhotoDomainDecision & { readonly allowed: boolean } {
  const imageDomain = domainOf(imageUrl);
  const pageDomain = domainOf(pageUrl);
  if (imageDomain === null) return { domain: '', trust: 'external', denied: true, allowed: false };
  const image = classifyDomain(imageDomain, brand);
  const page = pageDomain === null ? null : classifyDomain(pageDomain, brand);
  if (image.denied || page?.denied === true) {
    return { domain: imageDomain, trust: 'external', denied: true, allowed: false };
  }
  const rank: Record<PhotoTrust, number> = { manufacturer: 0, supplier: 1, external: 2 };
  const trust = page !== null && rank[page.trust] < rank[image.trust] ? page.trust : image.trust;
  return { domain: imageDomain, trust, denied: false, allowed: true };
}

/** Домены для site:-запросов: производитель бренда + сайты поставщиков. */
export function trustedSiteDomains(brand: string): string[] {
  const manufacturer = MANUFACTURER_DOMAINS[normalizeBrandKey(brand)] ?? [];
  return [...manufacturer, ...Object.values(SUPPLIER_DOMAINS).flat()];
}
