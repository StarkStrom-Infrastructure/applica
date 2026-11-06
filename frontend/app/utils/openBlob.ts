/**
 * Opens a fetched file through a link click, which popup blockers allow more
 * often than window.open after an await, and releases the URL again.
 */
export function openBlob(blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.target = '_blank'
  link.rel = 'noopener'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
