import type { QueryClient } from '@tanstack/vue-query'
import { queryKeys, tagCountKeys } from '../api/queryKeys'

/**
 * Every cached family a tag merge changes on the server (TEEDY-125), as key PREFIXES: the tag
 * list and every tag detail (the target gains synonyms and ACLs, the sources' children a new
 * parent), the document list and every document detail (documents change tags, trashed ones
 * included), the auto-tagging rules (they point at the target now), the audit log, and the counts.
 *
 * The tag detail is the one that loses data when it is missed: the tag editor seeds its synonym
 * chips from it and sends the whole list back on save, so a detail cached before the merge would
 * write the target's synonyms back WITHOUT the names the merge carried over.
 */
export const tagMergeKeys = [
  queryKeys.tags(),
  ['tag'],
  queryKeys.documents(),
  ['document'],
  queryKeys.trash(),
  ['tagmatchrules'],
  ['auditlog'],
  ...tagCountKeys,
] as const

/** Marks everything a merge changed as stale, so the next read goes back to the server. */
export function invalidateAfterTagMerge(queryClient: QueryClient) {
  for (const key of tagMergeKeys) {
    void queryClient.invalidateQueries({ queryKey: key })
  }
}
