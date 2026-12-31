/**
 * Мегарос: клиентский API ABCP по выданному адресу, логину и MD5 пароля.
 * Контракт источника: GET {host}/search/articles с `useOnlineStocks=1`;
 * при выключенных кроссах `withOutAnalogs=1` считается точным запросом.
 * Исходные бренд/артикул не переписываются. Без настроек — blocked_external.
 */

import { createHash } from 'node:crypto';
import type { Offer, SupplierAdapter, SupplierCapabilities } from '../types';
import {accountContext,checkHistory,contextFailure,instantOrder,opaqueOfferKey,type MegarosWire} from './megaros-orders';
import {
  articleIdentity,
  blockedOrder,
  blockedSearch,
  buildUrl,
  defaultNow,
  failedSearch,
  fetchJson,
  integrationError,
  invalidResponse,
  isRecord,
  makeOffer,
  missingTransportError,
  normalizeIdentity,
  parseDaysFromHours,
  parseInteger,
  parseKopecks,
  readText,
  readySearch,
  type SupplierAdapterOptions,
} from './shared';

export interface MegarosConfig {
  /** Выданный адрес вида `имя.public.api.abcp.ru`. */
  readonly endpoint: string;
  readonly login: string;
  /** 32-значный MD5 пароля API; открытый пароль сюда не передаётся. */
  readonly passwordMd5: string;
  /** Server-only verified account agreement. Never an input from the CRM request.
   * No account is preconfigured. Record only a provider-confirmed fixed price/zero-fee route. */
  readonly protectedRoute?: {
    readonly accountScope:string;
    readonly supplierCode:string;
    readonly shipmentAddress:string|null;
    readonly shipmentMethod:string|null;
    readonly paymentMethod:string|null;
    readonly shipmentOffice:string|null;
    readonly currency:'RUB';
    readonly priceTerms:'fixed-search-unit-price';
    readonly deliveryChargeKopecks:0;
    readonly evidenceRef:string;
    readonly expiresAt:string;
  };
}

const SUPPLIER_ID = 'megaros' as const;
const TITLE = 'Мегарос';
const CAPABILITIES: SupplierCapabilities = {
  articleSearch: true,
  analogSearch: true,
  submitOrder: true,
};
const TIMEOUT_MS = 15_000;

function resolveEndpoint(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const value = raw.trim();
  if (value.length === 0) return null;
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    if (
      url.protocol !== 'https:' ||
      url.username.length > 0 ||
      url.password.length > 0 ||
      url.port.length > 0 ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      url.pathname !== '/'
    ) {
      return null;
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.public\.api\.abcp\.ru$/u.test(url.hostname)) {
      return null;
    }
    if (url.hostname === 'demo.public.api.abcp.ru') return null;
    return url.origin;
  } catch {
    return null;
  }
}

function abcpFailure(code: string | null): ReturnType<typeof integrationError> | null {
  if (code === '102') {
    return integrationError('auth', 'ABCP отклонил логин или MD5 пароля Мегарос (код 102).', false, SUPPLIER_ID);
  }
  if (code === '103') {
    return integrationError(
      'access_denied',
      'Мегарос запретил доступ к API (код ABCP 103). Проверьте права аккаунта и разрешённый IP.',
      false,
      SUPPLIER_ID,
    );
  }
  if (code === '104') {
    return integrationError(
      'not_configured',
      'ABCP не подтвердил доступ сайта Мегарос (код 104). Уточните адрес API у поставщика.',
      false,
      SUPPLIER_ID,
    );
  }
  return null;
}

function assertBusiness(value: unknown): ReturnType<typeof integrationError> | null {
  if (!isRecord(value)) return null;
  const code = value.errorCode;
  if (code !== undefined && code !== null && code !== '' && code !== 0 && code !== '0') {
    const known = abcpFailure(typeof code === 'string' || typeof code === 'number' ? String(code) : null);
    return (
      known ??
      integrationError(
        'upstream_error',
        'Клиентский API ABCP сообщил об ошибке операции. Данные не использованы.',
        true,
        SUPPLIER_ID,
      )
    );
  }
  if (value.status === 0 || value.status === '0' || value.status === false) {
    return integrationError(
      'upstream_error',
      'Клиентский API ABCP сообщил об ошибке операции. Данные не использованы.',
      true,
      SUPPLIER_ID,
    );
  }
  return null;
}

/** ABCP может прислать массив или PHP-объект с числовыми ключами. */
function responseRows(value: unknown): readonly unknown[] | null {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Object.keys(value).length > 0) return Object.values(value);
  return null;
}

// External account terms must be explicitly supplied in a new deployment.
export function createMegarosAdapter(
  options: SupplierAdapterOptions<MegarosConfig> = {},
): SupplierAdapter {
  const endpoint = resolveEndpoint(options.config?.endpoint);
  const login = options.config?.login.trim() ?? '';
  const passwordMd5 = (options.config?.passwordMd5 ?? '').trim().toLowerCase();
  const passwordValid = /^[a-f0-9]{32}$/u.test(passwordMd5);
  const configured = endpoint !== null && login.length > 0 && passwordValid;
  const missing: string[] = [];
  if (options.config?.endpoint === undefined || options.config.endpoint.trim().length === 0) {
    missing.push('MEGAROS_ENDPOINT');
  }
  if (login.length === 0) missing.push('MEGAROS_LOGIN');
  if (!passwordValid) missing.push('MEGAROS_PASSWORD_MD5');
  const transport = options.transport;
  const now = options.now ?? defaultNow;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;

  const scope=configured?createHash('sha256').update(JSON.stringify([endpoint,login])).digest('hex'):null;
  // Production activation must be separately reviewed & sourced; there is intentionally no
  // database/UI/env boolean that could fabricate a supplier-side commercial guarantee.
  const rule=options.config?.protectedRoute;
  const activeRule=()=>!!(rule && scope && rule.accountScope===scope && rule.currency==='RUB' && rule.priceTerms==='fixed-search-unit-price' && rule.deliveryChargeKopecks===0 && readText(rule.evidenceRef,200) && Number.isFinite(Date.parse(rule.expiresAt)) && Date.parse(rule.expiresAt)>now().getTime());
  function wire():MegarosWire|null{
    if(!configured||!scope||!endpoint||!transport)return null;
    const creds={userlogin:login,userpsw:passwordMd5};
    return {scope,
      ...(activeRule()?{priceGuard:(s:string,wh:string,addr:string|undefined,delivery:string|undefined,pay:string|undefined,office:string|undefined)=>Boolean(activeRule()&&rule&&s===scope&&rule.supplierCode===wh&&rule.shipmentAddress===(addr??null)&&rule.shipmentMethod===(delivery??null)&&rule.paymentMethod===(pay??null)&&rule.shipmentOffice===(office??null))}:{}),
      async get(path,params={}){
        const reply=await fetchJson(transport,{url:buildUrl(endpoint,path,{...params,...creds}),method:'GET',headers:{Accept:'application/json'},timeoutMs,idempotent:true,supplierId:SUPPLIER_ID});
        if(!reply.ok)return reply;
        const fail=assertBusiness(reply.value);return fail?{ok:false,error:fail}:reply;
      },
      async instant(form){
        form.set('userlogin',login);form.set('userpsw',passwordMd5);
        return fetchJson(transport,{url:endpoint+'/orders/instant',method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:form.toString(),timeoutMs,idempotent:false,supplierId:SUPPLIER_ID});
      }
    };
  }
  return {
    id: SUPPLIER_ID,
    orderAccountScope:()=>scope,
    async checkMegarosHistory(query){
      const w=wire();return w?checkHistory(w.get,query):{complete:false,matches:[],reason:'Кабинет Мегароса не настроен.'};
    },
    async loadOrderContext(query){
      const w=wire();return w?accountContext(w,query):contextFailure('not_configured','Для этого подключения не заданы корректные реквизиты или транспорт.');
    },
    title: TITLE,
    capabilities: CAPABILITIES,
    status() {
      if (missing.length > 0) return 'blocked_external';
      if (endpoint === null) return 'error'; // адрес передан, но недопустим
      return transport === undefined ? 'error' : 'ready';
    },
    async searchByArticle(input) {
      if (missing.length > 0) {
        return blockedSearch(
          SUPPLIER_ID,
          missing,
          'Настройки клиентского API Мегарос не заданы полностью.',
        );
      }
      if (endpoint === null) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'not_configured',
            'Укажите выданный Мегарос адрес вида имя.public.api.abcp.ru; адрес сайта и произвольные URL не подходят.',
            false,
            SUPPLIER_ID,
          ),
        );
      }
      if (transport === undefined) {
        return failedSearch(SUPPLIER_ID, missingTransportError(SUPPLIER_ID));
      }
      const article = readText(input.article, 128);
      if (article === null) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError('invalid_input', 'Укажите артикул длиной до 128 символов.', false, SUPPLIER_ID),
        );
      }
      const brand = readText(input.brand, 128);
      const includeCrosses = input.exactOnly === false;

      const url = buildUrl(endpoint, '/search/articles', {
        userlogin: login,
        userpsw: passwordMd5,
        number: article,
        ...(brand === null ? {} : { brand }),
        useOnlineStocks: '1',
        withOutAnalogs: includeCrosses ? '0' : '1',
      });
      const outcome = await fetchJson(transport, {
        url,
        method: 'GET',
        headers: { Accept: 'application/json' },
        timeoutMs,
        idempotent: true,
        supplierId: SUPPLIER_ID,
      });
      if (!outcome.ok) return failedSearch(SUPPLIER_ID, outcome.error);

      const business = assertBusiness(outcome.value);
      if (business !== null) return failedSearch(SUPPLIER_ID, business);

      const rows = responseRows(outcome.value);
      if (rows === null) {
        return failedSearch(
          SUPPLIER_ID,
          invalidResponse(SUPPLIER_ID, 'ABCP вернул ответ без списка предложений.', outcome.httpStatus),
        );
      }

      const offers: Offer[] = [];
      let skipped = 0;
      for (const value of rows) {
        if (!isRecord(value)) {
          return failedSearch(
            SUPPLIER_ID,
            invalidResponse(SUPPLIER_ID, 'ABCP вернул некорректную товарную строку.', outcome.httpStatus),
          );
        }
        const rowArticle = readText(value.number, 512);
        const rowBrand = readText(value.brand, 256);
        // ABCP отдаёт supplierCode числом; readText принимает только строки.
        const supplierCode =
          typeof value.supplierCode === 'number' && Number.isSafeInteger(value.supplierCode)
            ? String(value.supplierCode)
            : readText(value.supplierCode, 128);
        if (rowArticle === null || rowBrand === null || supplierCode === null) {
          // Одна неполная строка не должна обнулять всю выдачу: пропускаем её.
          skipped += 1;
          continue;
        }
        const isOriginal =
          (articleIdentity(rowArticle) === articleIdentity(article) &&
            (brand === null || normalizeIdentity(rowBrand) === normalizeIdentity(brand)));
        if (!includeCrosses && !isOriginal) continue;

        const offer = makeOffer({
          supplierId: SUPPLIER_ID,
          brand: rowBrand,
          article: rowArticle,
          name: value.description,
          purchasePriceKopecks: parseKopecks(value.price),
          quantity: parseInteger(value.availability),
          deliveryDays: parseDaysFromHours(value.deliveryPeriodMax ?? value.deadlineReplace ?? value.deliveryPeriod),
          isOriginal,
        });
        if (offer === null) {
          skipped += 1;
        } else {
          const itemKey = opaqueOfferKey(value.itemKey);
          const supplierCodeText =
            typeof value.supplierCode === 'number' ? String(value.supplierCode) : supplierCode;
          offers.push({
            ...offer,
            ...(itemKey === null ? {} : { supplierProductId: itemKey }),
            warehouseId: supplierCodeText,
            supplierMeta: {packing:parseInteger(value.packing), minDeadlineHours:parseInteger(value.deliveryPeriod), maxDeadlineHours:parseInteger(value.deliveryPeriodMax ?? value.deadlineReplace ?? value.deliveryPeriod)},
          });
        }
      }

      if (rows.length > 0 && offers.length === 0) {
        return failedSearch(
          SUPPLIER_ID,
          integrationError(
            'invalid_response',
            'ABCP вернул строки без подтверждённых цены, остатка или срока; пустой успех не выдаётся.',
            false,
            SUPPLIER_ID,
          ),
        );
      }
      const warnings = skipped > 0
        ? ['Часть строк ABCP исключена: неподтверждённые цена, остаток или срок.']
        : [];
      return readySearch(SUPPLIER_ID, offers, now, { warnings });
    },

    async submitOrder(input) {
      const w=wire();
      return w ? instantOrder(w,input) : blockedOrder(SUPPLIER_ID,missing,'Для этого подключения не заданы корректные реквизиты или транспорт.');
    },
  };
}
