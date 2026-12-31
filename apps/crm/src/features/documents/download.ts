import { documentFileName, downloadDocumentFile, type PrintDocumentDto } from '../../lib/documents-api'

/**
 * Скачивание документа через API: cookie-сессия, blob и имя файла из
 * Content-Disposition (fallback — PA-<code>-<number>.<ext> по контракту).
 */
export async function saveDocumentFile(item: PrintDocumentDto): Promise<string> {
  const file = await downloadDocumentFile(item.id)
  const filename = file.filename ?? documentFileName(item.templateCode, item.number, item.format)
  const url = URL.createObjectURL(file.blob)
  try {
    // Явно window.document: параметр item не затеняет глобальный document.
    const link = window.document.createElement('a')
    link.href = url
    link.download = filename
    link.rel = 'noopener'
    window.document.body.appendChild(link)
    link.click()
    link.remove()
  } finally {
    // Даём браузеру время начать загрузку перед освобождением URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
  return filename
}
