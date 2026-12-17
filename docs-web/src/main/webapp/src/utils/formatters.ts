import { activeLocaleTag } from '../uiLocale'

// Dates follow the UI language, not the browser's: a German UI in an English browser must
// still read "10. Sept. 2026". The presets keep each screen's existing level of detail.
export const DATE_SHORT: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }
export const DATE_LONG: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', day: 'numeric' }
export const DATE_NUMERIC: Intl.DateTimeFormatOptions = {}
export const DATETIME_SHORT: Intl.DateTimeFormatOptions = { ...DATE_SHORT, hour: '2-digit', minute: '2-digit' }

function toDate(value: string | number): Date {
  return new Date(typeof value === 'string' ? Number(value) || value : value)
}

export function formatDate(value: string | number, options: Intl.DateTimeFormatOptions = DATE_SHORT): string {
  return toDate(value).toLocaleDateString(activeLocaleTag(), options)
}

/** Date plus time of day; without options, the locale's default date-time form. */
export function formatDateTime(value: string | number, options?: Intl.DateTimeFormatOptions): string {
  return toDate(value).toLocaleString(activeLocaleTag(), options)
}

// Binary units: formatBytes renders KB/MB/GB against powers of 1024. Any UI that
// lets a user enter a size in these units must convert with the SAME basis, or the
// entered value and the displayed value disagree.
export const BYTES_PER_KB = 1024
export const BYTES_PER_MB = 1024 * 1024
export const BYTES_PER_GB = 1024 * 1024 * 1024

export function formatBytes(bytes: number): string {
  if (bytes < BYTES_PER_KB) return `${bytes} B`
  if (bytes < BYTES_PER_MB) return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`
  if (bytes < BYTES_PER_GB) return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`
  return `${(bytes / BYTES_PER_GB).toFixed(1)} GB`
}

export const formatFileSize = formatBytes
export const formatStorage = formatBytes
