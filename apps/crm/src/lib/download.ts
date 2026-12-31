/**
 * Сохранение файла, полученного из API (blob) без утечки object URL.
 * Имя файла берётся из ответа сервера; вызывающий код передаёт честный fallback.
 */
export function saveBlobAsFile(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Браузер не поддерживает сохранение файла.')
  }
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}
