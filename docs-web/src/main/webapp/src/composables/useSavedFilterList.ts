import { computed } from 'vue'
import { useRoute, type RouteLocationRaw } from 'vue-router'
import { useQuery } from '@tanstack/vue-query'
import { listSavedFilters, type SavedFilterItem, type SharedSavedFilterItem } from '../api/savedfilter'
import {
  FILTER_KEYS,
  serialize as serializeFilterQuery,
  parse as parseFilterQuery,
  equals as filterQueriesEqual,
} from '../utils/savedFilterQuery'

/** The shape the apply/highlight paths need — all a filter is, once it is being applied. */
export type ApplicableFilter = { id: string; name: string; query: string }

/**
 * The saved filters of this account, which of them the current route shows, and how to open one. Reads
 * only: the toolbar of the document list manages them, the navigation panel just opens them.
 */
export function useSavedFilterList() {
  const route = useRoute()

  // The "save" affordance is derived from the RAW route.query (NOT the tagFilter store's
  // hasActiveFilters, which excludes `workflow`), so a workflow-only filter is saveable.
  // The dimension list itself, and the verbatim-capture / order-insensitive-compare rules,
  // live in utils/savedFilterQuery so capturing a filter and recognising an APPLIED one
  // share one definition.
  const hasSavableFilter = computed(() =>
    FILTER_KEYS.some((k) => {
      const v = route.query[k]
      return v !== undefined && v !== null && v !== ''
    }),
  )

  function currentQueryString(): string {
    return serializeFilterQuery(route.query)
  }

  const { data: filtersData } = useQuery({
    queryKey: ['savedFilters'],
    queryFn: () => listSavedFilters().then((r) => r.data),
  })

  const filters = computed<SavedFilterItem[]>(() => filtersData.value?.saved_filters ?? [])

  // #51: the filters OTHER users have published. A section of its own, never mixed into the
  // caller's own list — the reporter's split view: "my own local filters" vs "filters from
  // others".
  const sharedFilters = computed<SharedSavedFilterItem[]>(() => filtersData.value?.shared_filters ?? [])

  // The filters that can actually BE the applied one. A shared filter naming tags this viewer
  // cannot read is excluded BY CONSTRUCTION: its query comes back empty from the server, so
  // including it would let an unfiltered-looking route match it and mark the toolbar with
  // somebody else's filter name.
  const applicableFilters = computed<ApplicableFilter[]>(() => [
    ...filters.value,
    ...sharedFilters.value.filter((f) => f.hidden_tag_count === 0),
  ])

  // #297: which stored filter is APPLIED right now. DERIVED state — the active filter is
  // the stored one whose query selects the same documents as the current route. The
  // comparison is order-insensitive, so a filter saved from a differently-ordered URL still
  // matches the canonical one tagFilter.buildFilterQuery rewrites, and `favorites` is not a
  // dimension, so toggling favourites cannot un-highlight the applied filter.
  //
  // An UNFILTERED route never has an active filter: without this guard, a stored filter
  // with an empty query would match the bare document list and leave the toolbar
  // permanently marked.
  const activeFilter = computed<ApplicableFilter | null>(() => {
    if (!hasSavableFilter.value) return null
    const current = currentQueryString()
    return applicableFilters.value.find((f) => filterQueriesEqual(current, f.query)) ?? null
  })

  // #297 part 2: the applied filter's IDENTITY, persisted in the URL as `filter=<id>` by
  // applyFilter and carried through every later criteria edit by the store's serializer
  // (tagFilter.buildFilterQuery). Only a non-empty scalar counts — a hand-edited or
  // duplicated key is no identity.
  const routeFilterId = computed<string | null>(() => {
    const raw = route.query.filter
    return typeof raw === 'string' && raw !== '' ? raw : null
  })

  // The MODIFIED state: a filter was LOADED and its criteria have since been edited, so
  // nothing matches exactly any more but the URL still says which filter this started as.
  // Ranked strictly BELOW an exact match — comparison is the truth, an id is only memory —
  // and gated on the same unfiltered guard, so clearing the criteria reads as plain even in
  // the instant before the serializer drops the now-meaningless id. An id naming a filter
  // that no longer exists (deleted in another tab) names nothing: also plain.
  const modifiedFilter = computed<ApplicableFilter | null>(() => {
    if (activeFilter.value || !hasSavableFilter.value) return null
    const id = routeFilterId.value
    if (!id) return null
    return applicableFilters.value.find((f) => f.id === id) ?? null
  })

  // The applied filter's identity rides in the URL alongside its criteria, so it survives
  // a reload and the back button, and the store's serializer carries it through every
  // later criteria edit — which is what turns an edit into the MODIFIED state instead of
  // a silent drop to plain. Applying another filter replaces the id; clearing the
  // criteria drops it (the serializer emits it only alongside a real dimension).
  function filterLocation(filter: ApplicableFilter): RouteLocationRaw {
    return { name: 'documents', query: { ...parseFilterQuery(filter.query), filter: filter.id } }
  }

  return {
    filters,
    sharedFilters,
    hasSavableFilter,
    activeFilter,
    modifiedFilter,
    currentQueryString,
    filterLocation,
  }
}
