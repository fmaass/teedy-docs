import api from './client'

// Share-by-URL client over ShareResource (@Path("/share")).
//
// A share is modelled backend-side as an ACL of type SHARE on a document: the
// share id doubles as the ACL target id and is the token passed as ?share=<id>
// on anonymous document/file reads. There is no dedicated "list shares"
// endpoint — active shares are surfaced in the document detail response under
// acls[] where type === 'SHARE' (see listSharesFromAcls below).

export interface Share {
  id: string
  name: string
  perm: 'READ' | 'WRITE'
  type: 'SHARE'
  // Last day on which the link works (yyyy-MM-dd, the server's time zone); absent when it never expires.
  expiry_date?: string
  expired?: boolean
}

/**
 * The calendar day a date picker shows, as yyyy-MM-dd. Read from the local fields: going through
 * toISOString would hand over the day before wherever the browser is ahead of UTC.
 */
export function toExpiryDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** The yyyy-MM-dd last day of a link as a local date, for a date picker and for display. */
export function fromExpiryDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}

/**
 * Create a share on a document. Requires WRITE permission on the document.
 * The returned id is the share token used to build the anonymous link.
 */
export function createShare(documentId: string, name?: string, expiryDate?: Date | null) {
  const params = new URLSearchParams()
  params.set('id', documentId)
  if (name && name.trim()) params.set('name', name.trim())
  if (expiryDate) params.set('expiry_date', toExpiryDate(expiryDate))
  return api.put<Share>('/share', params)
}

/**
 * Set, change or remove (null) the last day of a share. Works on an expired link as well.
 */
export function updateShareExpiry(shareId: string, expiryDate: Date | null) {
  const params = new URLSearchParams()
  params.set('expiry_date', expiryDate ? toExpiryDate(expiryDate) : '')
  return api.post<Share>(`/share/${shareId}`, params)
}

/**
 * Delete (revoke) a share by its id. Requires WRITE permission on the linked
 * document.
 */
export function deleteShare(shareId: string) {
  return api.delete<{ status: string }>(`/share/${shareId}`)
}

/**
 * Build the public, unauthenticated share URL for a document/share pair. The
 * SPA uses hash routing, so the link targets the public #/share route which
 * threads ?share=<shareId> into every backend read.
 */
export function buildShareUrl(documentId: string, shareId: string): string {
  const base = window.location.href.split('#')[0]
  return `${base}#/share/${documentId}/${shareId}`
}
