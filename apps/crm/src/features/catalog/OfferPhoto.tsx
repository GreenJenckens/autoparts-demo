import { Button } from '@autopartsdemo/ui'
import { ImageOff, ImagePlus, LoaderCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Modal } from '../orders/OrderDialogs'
import { FAPI_PHOTO_CREDIT_COST, describeFapiPhotoError } from './fapi-photo-api'
import { useFapiPhotoCacheQuery, useRequestFapiPhotoMutation } from './fapi-photo-queries'
import { offerPhotoOriginalUrl, offerPhotoUrl } from './photo-lookup-api'
import { useOfferPhotoLookupQuery } from './photo-lookup-queries'

export interface OfferPhotoProps {
  brand: string
  article: string
  /** В компактных строках проценки — 44 px; по умолчанию 56 px. */
  size?: 'default' | 'compact'
}

/**
 * Миниатюра оффера из фото-библиотеки по brand+article.
 *
 * Запрос стартует только когда карточка приблизилась к viewport
 * (IntersectionObserver), ответ кэшируется react-query. Нет фото/библиотека
 * выключена — аккуратный placeholder; внешние URL не используются.
 */
export function OfferPhoto({ brand, article, size = 'default' }: OfferPhotoProps) {
  const holderRef = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [open, setOpen] = useState(false)
  const [thumbFailed, setThumbFailed] = useState(false)
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const [fapiStarted, setFapiStarted] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [fapiOpen, setFapiOpen] = useState(false)
  const [fapiFailed, setFapiFailed] = useState(false)
  const [fapiError, setFapiError] = useState<string | null>(null)

  useEffect(() => {
    if (visible) return
    const node = holderRef.current
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { rootMargin: '200px 0px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible])

  const lookup = useOfferPhotoLookupQuery(brand, article, visible)
  const photo = lookup.data?.photos[0] ?? null
  const loading = visible && lookup.isPending
  const unavailable = lookup.isError || (lookup.data !== undefined && lookup.data.status !== 'ok')
  const fapiCache = useFapiPhotoCacheQuery(brand, article, fapiStarted)
  const fapiMutation = useRequestFapiPhotoMutation(brand, article)
  const fapiPhoto = fapiMutation.data?.url ?? (fapiCache.data?.status === 'cached' ? fapiCache.data.url : null)
  const fapiLoading = fapiStarted && fapiCache.isPending && fapiPhoto === null

  useEffect(() => {
    if (!fapiStarted) return
    if (fapiCache.data?.status === 'not_fetched' && fapiPhoto === null) setConfirmOpen(true)
    if (fapiCache.data?.status === 'blocked_external') setFapiError(fapiCache.data.reason ?? 'FAPI недоступен')
    if (fapiCache.isError) setFapiError(describeFapiPhotoError(fapiCache.error))
  }, [fapiStarted, fapiCache.data, fapiCache.isError, fapiCache.error, fapiPhoto])

  useEffect(() => {
    setFapiFailed(false)
  }, [fapiPhoto])

  useEffect(() => {
    setThumbFailed(false)
    setPreviewSrc(photo ? offerPhotoOriginalUrl(photo.sha256) : null)
  }, [photo?.sha256, photo?.thumbUrl])

  const label = `${brand} ${article}`
  const px = size === 'compact' ? 44 : 56
  const box = size === 'compact' ? 'size-11' : 'size-14'

  return (
    <div ref={holderRef} className="shrink-0">
      {photo && !thumbFailed ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className={`group relative block ${box} overflow-hidden rounded-md bg-surface-2 ring-1 ring-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg`}
          aria-label={`Открыть фото ${label}`}
          title="Открыть фото крупнее"
        >
          <img
            src={offerPhotoUrl(photo.thumbUrl)}
            alt={`Фото ${label}`}
            width={px}
            height={px}
            loading="lazy"
            decoding="async"
            className={`${box} object-cover transition-transform duration-150 group-hover:scale-105 motion-reduce:transition-none`}
            onError={() => setThumbFailed(true)}
          />
        </button>
      ) : fapiPhoto && !fapiFailed ? (
        <button
          type="button"
          onClick={() => setFapiOpen(true)}
          className={`group relative block ${box} overflow-hidden rounded-md bg-surface-2 ring-1 ring-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-2 focus-visible:ring-offset-bg`}
          aria-label={`Открыть фото FAPI ${label}`}
          title="Фото FAPI — открыть крупнее"
        >
          <img
            src={fapiPhoto}
            alt={`Фото FAPI ${label}`}
            width={px}
            height={px}
            loading="lazy"
            decoding="async"
            className={`${box} object-cover transition-transform duration-150 group-hover:scale-105 motion-reduce:transition-none`}
            onError={() => setFapiFailed(true)}
          />
        </button>
      ) : (
        <div className="flex flex-col items-center gap-0.5">
          <div
            className={`flex ${box} items-center justify-center rounded-md border border-dashed border-border bg-surface-2/60 text-muted`}
            title={unavailable ? 'Фото нет в библиотеке' : loading ? 'Загружаем фото' : 'Фото не найдено в библиотеке'}
            aria-label={unavailable ? 'Фото нет в библиотеке' : loading ? 'Загружаем фото' : 'Фото не найдено'}
            aria-busy={loading || undefined}
          >
            {loading || fapiLoading ? (
              <LoaderCircle aria-hidden="true" className="size-5 animate-spin motion-reduce:animate-none" />
            ) : (
              <ImageOff aria-hidden="true" className="size-5" />
            )}
          </div>
          {!loading && !photo ? (
            <button
              type="button"
              className="inline-flex max-w-14 items-center gap-0.5 rounded-sm text-[9px] font-medium leading-tight text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
              onClick={() => {
                setFapiError(null)
                if (fapiPhoto) {
                  setFapiOpen(true)
                  return
                }
                if (fapiCache.data?.status === 'not_fetched') {
                  setConfirmOpen(true)
                  return
                }
                if (fapiCache.data?.status === 'blocked_external') {
                  setFapiError(fapiCache.data.reason ?? 'FAPI недоступен')
                  return
                }
                setFapiStarted(true)
              }}
              disabled={fapiLoading}
              aria-label={`Фото из FAPI для ${label}`}
              title="Запросить платное фото у FAPI (50 кредитов, кеш бесплатен)"
            >
              <ImagePlus aria-hidden="true" className="size-2.5 shrink-0" />
              Фото из FAPI
            </button>
          ) : null}
          {fapiError ? (
            <p role="alert" className="max-w-20 break-words text-center text-[9px] leading-tight text-danger">
              {fapiError}
            </p>
          ) : null}
        </div>
      )}

      {confirmOpen ? (
        <Modal
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Запросить фото у FAPI?"
          description="Платное фото из каталога FAPI. Кредит списывается только при новом запросе; если фото уже в кеше, списания не будет."
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirmOpen(false)} disabled={fapiMutation.isPending}>Отмена</Button>
              <Button
                onClick={() => {
                  setFapiError(null)
                  fapiMutation
                    .mutateAsync()
                    .then(() => setConfirmOpen(false))
                    .catch((error: unknown) => setFapiError(describeFapiPhotoError(error)))
                }}
                loading={fapiMutation.isPending}
                loadingLabel="Запрашиваем"
              >
                Запросить
              </Button>
            </>
          }
        >
          <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-sm text-warning">
            Спишется {FAPI_PHOTO_CREDIT_COST} кредитов FAPI. Запрос выполняется только для этой детали; повторный показ из кеша бесплатен.
          </div>
          {fapiError ? <p role="alert" className="mt-2 text-sm text-danger">{fapiError}</p> : null}
        </Modal>
      ) : null}

      {fapiOpen && fapiPhoto ? (
        <Modal
          open={fapiOpen}
          onOpenChange={setFapiOpen}
          title={`Фото FAPI: ${brand} ${article}`}
          description="Фото запрошено у FAPI и сохранено в кеше компании. Повторный показ кредит не списывает."
          footer={<Button onClick={() => setFapiOpen(false)}>Закрыть</Button>}
        >
          <div className="flex justify-center rounded-md border border-border bg-surface-2 p-2">
            <img src={fapiPhoto} alt={`Фото FAPI ${label}`} className="max-h-[65vh] w-auto max-w-full rounded object-contain" decoding="async" />
          </div>
          <p className="mt-2 text-xs text-muted">Платное фото FAPI; внешний URL каталога не раскрывается.</p>
        </Modal>
      ) : null}

      {open && photo ? (
        <Modal
          open={open}
          onOpenChange={setOpen}
          title={`Фото: ${photo.brand ?? brand} ${photo.article ?? article}`}
          description="Фото из фотобиблиотеки компании. Показано через внутренний прокси CRM; внешний URL фото-сервера не раскрывается."
          footer={<Button onClick={() => setOpen(false)}>Закрыть</Button>}
        >
          <div className="flex justify-center rounded-md border border-border bg-surface-2 p-2">
            {previewSrc ? (
              <img
                src={previewSrc}
                alt={`Фото ${photo.brand ?? brand} ${photo.article ?? article}`}
                className="max-h-[65vh] w-auto max-w-full rounded object-contain"
                decoding="async"
                onError={() => {
                  // Оригинал не отдался — честно падаем на миниатюру, без пустой модалки.
                  if (previewSrc !== offerPhotoUrl(photo.thumbUrl)) setPreviewSrc(offerPhotoUrl(photo.thumbUrl))
                  else setPreviewSrc(null)
                }}
              />
            ) : (
              <div className="flex min-h-40 flex-col items-center justify-center gap-2 text-sm text-muted">
                <ImageOff aria-hidden="true" className="size-8" />
                Фото недоступно
              </div>
            )}
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted">
            <dt className="font-medium text-text">Бренд</dt>
            <dd>{photo.brand ?? brand}</dd>
            <dt className="font-medium text-text">Артикул</dt>
            <dd className="break-all">{photo.article ?? article}</dd>
            {photo.width && photo.height ? (
              <>
                <dt className="font-medium text-text">Размер</dt>
                <dd>{photo.width}×{photo.height} px</dd>
              </>
            ) : null}
            <dt className="font-medium text-text">SHA-256</dt>
            <dd className="break-all font-mono text-[10px]">{photo.sha256}</dd>
          </dl>
        </Modal>
      ) : null}
    </div>
  )
}
