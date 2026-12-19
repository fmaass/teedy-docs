// Module scope, not component scope: the post-upload pointer reconciliation must outlive the
// document view. A user who goes back to the list right after the upload unmounts this view
// while the server has not yet recorded the served file, and the list it lands on then caches
// the row without its thumbnail (#343). The reconciliation is what refreshes that list, so it
// cannot die with the component — it is bounded by its own attempt count instead.
import type { QueryClient } from '@tanstack/vue-query'
import type { DocumentDetail } from '../../api/document'
import { queryKeys } from '../../api/queryKeys'

// How many times an upload-complete invalidation is repeated while the document still
// reports files but no served-file pointer, and how long to wait between attempts.
const POINTER_SETTLE_ATTEMPTS = 3
const POINTER_SETTLE_DELAY_MS = 500

// The live settle per document id. Tokens come from one monotonic counter, never reused, so a
// settle that was superseded and is still parked in an await can never mistake a later settle's
// token for its own. A finished settle removes its entry, so the map only holds in-flight ones.
let pointerSettleCounter = 0
const pointerSettleTokens = new Map<string, number>()

/**
 * Start a pointer reconciliation for one document, superseding any settle still in flight
 * for that same document.
 *
 * SINGLE-FLIGHT WITH RESTART, not coalesce: `runUploads` fires once per batch (the
 * conflict path runs a second batch after the fresh one) and a new drop can start once
 * `busy` clears, so overlapping settles are reachable. Two live settlers would invalidate
 * the same exact key concurrently and cancel each other's refetch (vue-query's default
 * `cancelRefetch: true`), so at most one may run. Restart rather than coalesce because the
 * later wave is the one whose files still need a pointer: a settle already running for an
 * earlier batch can exit on ITS observation (e.g. the fresh batch's pointer landed) and
 * would leave a later batch — the one that actually added the first file — unreconciled.
 */
export function schedulePointerSettle(queryClient: QueryClient, documentId: string) {
  const token = ++pointerSettleCounter
  pointerSettleTokens.set(documentId, token)
  void settleServingPointer(queryClient, documentId, token)
}

/**
 * Refetch the document until its served-file pointer catches up with the upload (#199),
 * then refresh the document list once (#343).
 *
 * `file_id` is NOT written by PUT /file: DocumentUpdatedAsyncEvent →
 * DocumentUpdatedAsyncListener fills DOC_IDFILE_C after the request returns, so a single
 * invalidation has no happens-after relation to that write. Losing that race caches a
 * null pointer as fresh for the query's staleTime, and every consumer of the pointer (the
 * header Download link, list/gallery thumbnails) stays empty until something else
 * refetches. Re-invalidate a bounded number of times while the refetched document says it
 * HAS files but still carries no pointer.
 *
 * `refetchType: 'all'`: once the view is gone nothing observes the document query, and the
 * default (active only) would turn every further attempt into a no-op that can never see the
 * pointer land. The query stays cached well past the last attempt (gcTime), so its stored
 * query function is still there to call.
 *
 * Gated on `file_count > 0`: after a total upload failure a null pointer is the truth, and
 * looping on it would refetch three times for nothing. Scope is the first-file /
 * null-pointer case only — a version replace (non-null → non-null pointer) is not covered
 * here and is tracked separately (see useVersionUpload).
 *
 * The list refresh comes once the loop ends — pointer seen, nothing left to wait for, or
 * attempts exhausted — because a list loaded while the pointer was still unset holds that
 * row fresh for its staleTime. A superseded settle returns at its next checkpoint without
 * touching anything: the settle that replaced it owns the final refresh.
 */
async function settleServingPointer(queryClient: QueryClient, documentId: string, token: number) {
  // exact: ['document', id] is a leaf key; a prefix match would also invalidate unrelated
  // ['document', id, …] queries a future feature may add.
  const key = queryKeys.document(documentId)
  const isCurrent = () => pointerSettleTokens.get(documentId) === token
  try {
    for (let attempt = 0; attempt < POINTER_SETTLE_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, POINTER_SETTLE_DELAY_MS))
      }
      if (!isCurrent()) return
      // Awaited: invalidateQueries resolves once the refetch has settled, so the cache read
      // below sees the response this attempt asked for, not the previous one.
      await queryClient.invalidateQueries({ queryKey: key, exact: true, refetchType: 'all' })
      // The await above can span a newer batch; re-check before deciding whether another
      // round is warranted off data that is no longer this loop's concern.
      if (!isCurrent()) return
      const fresh = queryClient.getQueryData<DocumentDetail>(key)
      // No cached document (evicted), or the pointer is settled — nothing left to wait for.
      if (!fresh || !(fresh.file_count > 0 && !fresh.file_id)) break
    }
    // Cancel first: a list request already in flight may have read the row before the file was
    // recorded, and when that list has no data yet TanStack folds a plain invalidation into the
    // pending request instead of starting a new one — its file-less answer would then be fresh
    // for the staleTime. Cancelling guarantees the refresh is a request issued from here on.
    await queryClient.cancelQueries({ queryKey: queryKeys.documents() })
    void queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
  } finally {
    if (isCurrent()) pointerSettleTokens.delete(documentId)
  }
}
