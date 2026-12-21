import api from './client'
import type { RouteStepSummary } from './route'

export interface DocumentListItem {
  id: string
  title: string
  // Serialized via JsonUtil.nullable (DocumentResourceHelper / LegacyDocumentResponseMapper): a
  // document with no description arrives as JSON null, so consumers must guard the null case.
  description: string | null
  create_date: number
  update_date: number
  language: string
  file_id: string | null
  // Baked clockwise rotation of the main file's raster (0/90/180/270); drives the list
  // thumbnail/preview cache-bust so a rotated document shows the oriented raster.
  file_rotation?: number
  file_count: number
  tags: Array<{ id: string; name: string; color: string; icon?: string }>
  shared: boolean
  active_route?: boolean
  current_step_name?: string | null
  // Serialized via JsonUtil.nullable (DocumentResource): present only on search results, and null
  // when this row carries no highlight.
  highlight?: string | null
  // True if the current user has favorited this document (additive; per-user private state).
  favorite?: boolean
}

export interface DocumentListResponse {
  total: number
  documents: DocumentListItem[]
  suggestions: string[]
}

export interface Acl {
  id: string
  perm: 'READ' | 'WRITE'
  // Serialized via JsonUtil.nullable (LegacyDocumentResponseMapper): null for an unnamed SHARE ACL.
  name: string | null
  type: 'USER' | 'GROUP' | 'SHARE'
  // Only on a share link with a last day (yyyy-MM-dd, the server's time zone).
  expiry_date?: string
  expired?: boolean
}

export interface InheritedAcl {
  perm: 'READ' | 'WRITE'
  source_id: string
  source_name: string
  source_color: string
  id: string
  // Serialized via JsonUtil.nullable (LegacyDocumentResponseMapper): null for an unnamed SHARE ACL.
  name: string | null
  type: 'USER' | 'GROUP' | 'SHARE'
}

export interface DocumentDetail extends DocumentListItem {
  // Dublin-core metadata: each is serialized via JsonUtil.nullable
  // (LegacyDocumentResponseMapper / ExportUtil) and arrives as JSON null when unset.
  subject: string | null
  identifier: string | null
  publisher: string | null
  format: string | null
  source: string | null
  type: string | null
  coverage: string | null
  rights: string | null
  // The document creator is always present (added non-nullable server-side) — not on the
  // JsonUtil.nullable surface.
  creator: string
  writable: boolean
  // Explicit cover file id (#174): the file the user chose as the cover, or null when the cover is
  // derived from file order. Serialized via JsonUtil.nullable (LegacyDocumentResponseMapper). Distinct
  // from `file_id` (the derived served pointer the list/gallery thumbnails read).
  file_id_cover: string | null
  file_count: number
  contributors: Array<{ username: string; email: string }>
  // `create_date` is the LINKED document's own creation date (epoch millis), joined onto the
  // relation row server-side (RelationDao) so the related-documents lists can be ordered by age
  // without a fetch per link. It is the OTHER document's date in both directions, and NULL for a
  // legacy document row that carries none (the column is nullable): serialized via the mapper's
  // nullable helper, so the key is always present and an absent date arrives as an explicit null.
  relations: Array<{ id: string; title: string; source: boolean; create_date: number | null }>
  metadata: Array<{ id: string; name: string; type: string; value?: unknown; vocabulary?: string }>
  // `version` (zero-based), `create_date` (timestamp) and `creator` (current-version uploader's
  // username) are served additively by /document/:id and /file/list; the enriched file view uses them.
  files?: Array<{
    id: string
    // `name` and `creator` are serialized via JsonUtil.nullable (LegacyDocumentResponseMapper):
    // a legacy/inbox file can arrive with a null name, and a file's uploader can be null. Render
    // the name through the shared displayName() helper so a null never shows as a blank cell.
    name: string | null
    mimetype: string
    size: number
    rotation?: number
    version: number
    create_date: number
    creator: string | null
    // Live: true while the file's text and rasters are still being generated.
    processing?: boolean
  }>
  acls?: Acl[]
  inherited_acls?: InheritedAcl[]
  // Current active route step, present only when a route is active on this document AND the caller
  // is not anonymous. Carries `transitionable` (may the caller act now). See DocumentResource.
  route_step?: RouteStepSummary
}

export interface DocumentListParams {
  offset?: number
  limit?: number
  sort_column?: number
  asc?: boolean
  search?: string
  files?: boolean
  'search[tagMode]'?: 'and' | 'or'
  // Structured "awaiting my action" filter. Value 'me' restricts the list to documents whose
  // current route step targets the caller (the active_route/current_step_name row fields are
  // target-scoped to the same signal). Sent as a typed param instead of a literal `workflow:me`
  // token folded into the free-text search.
  'search[searchworkflow]'?: 'me'
  // Restrict the list to the current user's favorited documents. URL-round-trippable so it
  // composes with search/tags/pagination identically to every other filter dimension.
  favorites?: 'me'
}

/**
 * List documents. `options.signal` is the caller's cancellation handle (#290): TanStack Query
 * hands its queryFn an AbortSignal and aborts it once the query is superseded, and axios' XHR
 * adapter calls `request.abort()` when that signal fires — so a search the user has already
 * moved on from stops occupying a browser connection and can no longer overtake a newer
 * response. Browser-side only: the server-side search itself runs to completion.
 */
export function listDocuments(params: DocumentListParams, options?: { signal?: AbortSignal }) {
  return api.get<DocumentListResponse>('/document/list', { params, signal: options?.signal })
}

export function getDocument(id: string, files = true, shareId?: string) {
  const params: Record<string, unknown> = { files }
  if (shareId) params.share = shareId
  return api.get<DocumentDetail>(`/document/${id}`, { params })
}

export function createDocument(params: URLSearchParams) {
  return api.put<{ id: string }>('/document', params)
}

export function updateDocument(id: string, params: URLSearchParams) {
  return api.post<{ id: string }>(`/document/${id}`, params)
}

/**
 * Reverse the direction of the relation between two documents (#191):
 * POST /document/relation/swap, form params `id` + `target`.
 *
 * The pair is named in its CURRENT orientation — `fromDocumentId` is the document the link points
 * from today — and the server makes it read the other way round. WRITE is required on BOTH
 * documents; the server is the sole authority on that, and answers 404 (never 403) when either
 * document is unwritable, unknown or unrelated, so an unwritable counterpart is indistinguishable
 * from a missing one.
 */
export function swapRelation(fromDocumentId: string, toDocumentId: string) {
  const params = new URLSearchParams()
  params.set('id', fromDocumentId)
  params.set('target', toDocumentId)
  return api.post('/document/relation/swap', params)
}

/**
 * Set the explicit cover file of a document (#174): POST /document/:id/cover, form param `file`.
 * The chosen file must be attached to the document; the server reconciles the served pointer.
 */
export function setDocumentCover(documentId: string, fileId: string) {
  const params = new URLSearchParams()
  params.set('file', fileId)
  return api.post(`/document/${documentId}/cover`, params)
}

/**
 * Clear the explicit cover of a document (#174): DELETE /document/:id/cover. The served cover
 * reverts to the derived first-file-by-order behaviour.
 */
export function clearDocumentCover(documentId: string) {
  return api.delete(`/document/${documentId}/cover`)
}

/**
 * Build the form body for an outgoing-relations edit via POST /document/:id.
 *
 * The update endpoint validates `title` and `language` as REQUIRED before it processes
 * relations (DocumentResource#update), so both are always sent — omitting them would
 * fail the whole request. Only relation fields are otherwise included, so a relations-only
 * edit never touches the document's other fields (tags, description, metadata): the backend
 * partial-update contract preserves any param not present in the body.
 *
 * `outgoingIds` is the FULL surviving list of outgoing (source=true) relation targets. When
 * it is empty, the `relations_reset=true` sentinel is sent so the backend clears the last
 * outgoing relation (an empty `relations` list is otherwise indistinguishable from "omitted"
 * and would preserve the existing relations).
 */
export function buildRelationsParams(
  title: string,
  language: string,
  outgoingIds: string[],
): URLSearchParams {
  const params = new URLSearchParams()
  params.append('title', title)
  params.append('language', language)
  if (outgoingIds.length === 0) {
    params.append('relations_reset', 'true')
  } else {
    for (const id of outgoingIds) params.append('relations', id)
  }
  return params
}

/**
 * Import a new document from an .eml email file via PUT /api/document/eml
 * (multipart/form-data, param `file`). The backend parses the email, uses its
 * subject as the title, and attaches the body + attachments as files; it returns
 * the new document's id. Normal authenticated user — not admin-gated.
 */
export function importEml(file: File) {
  const formData = new FormData()
  formData.append('file', file)
  return api.put<{ id: string }>('/document/eml', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}

export function deleteDocument(id: string) {
  return api.delete(`/document/${id}`)
}

export interface TrashItem {
  id: string
  title: string
  description: string | null
  language: string
  create_date: number
  delete_date: number
}

export interface TrashListResponse {
  total: number
  documents: TrashItem[]
}

export function listTrash(params?: { limit?: number; offset?: number }) {
  return api.get<TrashListResponse>('/document/trash', { params })
}

export function duplicateDocument(id: string) {
  return api.post<{ id: string }>(`/document/${id}/duplicate`)
}

export function restoreDocument(id: string) {
  return api.post(`/document/${id}/restore`)
}

export function permanentDeleteDocument(id: string) {
  return api.delete(`/document/${id}/permanent`)
}

export function emptyTrash() {
  return api.delete<{ deleted_count: number }>('/document/trash')
}

/**
 * Download the current user's account export as a ZIP Blob via GET /document/export. The
 * archive contains the caller's own documents + their files + a manifest.json describing
 * them. It is an EXPORT, not a backup: it omits sharing permissions (ACLs), tags, comments,
 * relations, users and configuration. The endpoint enforces a kill switch, a document-count
 * cap and a concurrency limit — a rejection comes back as a typed error (ExportDisabled /
 * ExportTooLarge / ExportBusy) whose message the caller surfaces.
 */
export async function exportAccountBlob(): Promise<Blob> {
  const res = await api.get('/document/export', { responseType: 'blob' })
  return res.data as Blob
}
