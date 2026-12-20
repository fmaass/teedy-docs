import api from './client'

/** A metadata definition as a document type uses it. */
export interface DocumentTypeField {
  id: string
  required: boolean
}

export interface DocumentType {
  id: string
  name: string
  /** `emoji:<grapheme>` or `set:<iconId>`, as for a tag; absent without one. */
  icon?: string
  order: number
  metadata: DocumentTypeField[]
}

export interface DocumentTypeInput {
  name: string
  icon: string | null
  metadata: DocumentTypeField[]
}

export function listDocumentTypes() {
  return api.get<{ document_types: DocumentType[] }>('/documenttype')
}

function form(input: DocumentTypeInput, clearing: boolean): URLSearchParams {
  const params = new URLSearchParams()
  params.set('name', input.name)
  // On an update a parameter that is left out keeps the stored value, so what was removed has to be
  // sent empty. A new type starts without either.
  if (input.icon || clearing) params.set('icon', input.icon ?? '')
  for (const field of input.metadata) params.append('metadata_id', field.id)
  if (!input.metadata.length && clearing) params.append('metadata_id', '')
  for (const field of input.metadata) if (field.required) params.append('required_metadata_id', field.id)
  return params
}

/** A new type goes last; its position is left to the server. */
export function createDocumentType(input: DocumentTypeInput) {
  return api.put<{ id: string }>('/documenttype', form(input, false))
}

/** Replaces the name, the icon and the whole list of fields; the position stays. */
export function updateDocumentType(id: string, input: DocumentTypeInput) {
  return api.post<{ id: string }>(`/documenttype/${id}`, form(input, true))
}

export function deleteDocumentType(id: string) {
  return api.delete<{ status: string }>(`/documenttype/${id}`)
}

/**
 * How many documents keep a type from being deleted, trashed ones included, read from the refusal of
 * the deletion. Undefined for any other failure, and for a refusal without a number.
 */
export function documentsUsingType(error: unknown): number | undefined {
  const data = (error as { response?: { data?: { type?: unknown; count?: unknown } } } | null | undefined)?.response?.data
  return data?.type === 'DocumentTypeInUse' && typeof data.count === 'number' ? data.count : undefined
}
