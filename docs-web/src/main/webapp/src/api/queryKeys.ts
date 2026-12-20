/**
 * Single source of truth for TanStack Vue Query cache keys.
 *
 * Query keys are strings scattered across stores/composables/views; when a
 * mutation must invalidate a read, both sides have to agree on the exact key
 * prefix or the invalidation silently no-ops (stale sidebar/facet counts were
 * the recorded symptom). Centralising the keys here makes "which mutation
 * invalidates which read" auditable and refactor-safe.
 *
 * Prefixes intentionally match the string literals already used by the wider
 * app (`'documents'`, `['document', id]`, `'tags'`, `'trash'`, `'app-info'`)
 * so this module can be adopted incrementally without breaking untouched views.
 */
export const queryKeys = {
  /** Paginated document list (the DocumentList table). */
  documents: () => ['documents'] as const,
  /** A single document detail by id (slide-over, document view). */
  document: (id: string) => ['document', id] as const,
  /** Full tag list. */
  tags: () => ['tags'] as const,
  /**
   * The whole /tag/stats body (direct per-tag counts and subtree counts). Every reader caches
   * the WHOLE body and picks its field with `select`: a reader that cached only one field would
   * hand every other reader of this shared key a body of the wrong shape.
   */
  tagStats: () => ['tagStats'] as const,
  /** Per-tag "may this subtree be deleted" verdict (tag management screen, #298). */
  tagMaintenance: () => ['tagMaintenance'] as const,
  /** Facet counts for the current selection/exclusion. */
  tagFacets: () => ['tagFacets'] as const,
  /** Tag co-occurrence pairs (facets-mode tree). */
  tagCoOccurrence: () => ['tagCoOccurrence'] as const,
  /**
   * The instance's custom tag icon set (#287). One shared list, read by every tag form's icon
   * picker and by the management section that maintains it — so an upload or a deletion has one
   * key to invalidate and every picker on the page follows.
   */
  tagIcons: () => ['tagIcons'] as const,
  /**
   * The CALLING user's own access counts for one document and its files (#300). One key for both
   * consumers — the document header and the file panel — so a document view issues ONE request for
   * the numbers both of them render.
   */
  accessCounts: (id: string) => ['access-counts', id] as const,
  /** The document types an administrator has defined. */
  documentTypes: () => ['documentTypes'] as const,
  /** Trashed documents. */
  trash: () => ['trash'] as const,
  /** Application info. */
  app: () => ['app-info'] as const,
  /** Theme configuration (custom app name / colors / css / asset versions). */
  theme: () => ['theme'] as const,
  /**
   * The custom theme script SOURCE. Deliberately its own key: the theme payload carries only the
   * script's version token (what the app root needs to inject it), while the Branding editor needs
   * the text — so invalidating one must not force a fetch of the other.
   */
  themeScript: () => ['theme-script'] as const,
} as const

/**
 * Every query whose result depends on the set of tags on documents. A tag
 * add/remove/bulk edit or a document CRUD staling these keeps sidebar and facet
 * counts in sync. Passed as the partial-match prefix to `invalidateQueries`.
 */
export const tagCountKeys = [
  queryKeys.tagStats(),
  queryKeys.tagFacets(),
  queryKeys.tagCoOccurrence(),
  // The maintenance verdict is "does anything in this subtree carry a document" — the same
  // question, so the same staling. A tag that gained its first document elsewhere in the session
  // must stop reading as deletable on the management screen.
  queryKeys.tagMaintenance(),
] as const
