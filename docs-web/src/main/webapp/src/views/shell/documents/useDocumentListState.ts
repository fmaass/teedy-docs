import { computed, ref, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { keepPreviousData, useQuery } from '@tanstack/vue-query'
import { listDocuments, type DocumentListResponse } from '../../../api/document'
import { queryKeys } from '../../../api/queryKeys'
import { useClampedOffset } from '../../../composables/useClampedOffset'
import { useTagFilterStore } from '../../../stores/tagFilter'
import { readDeviceSetting, writeDeviceSetting } from '../../../utils/deviceStorage'
import { clampPageSize, DEFAULT_PAGE_SIZE } from '../../../utils/pagination'

export const LIST_LAYOUTS = ['list', 'compact', 'gallery'] as const
export type ListLayout = (typeof LIST_LAYOUTS)[number]

export type SortField = 'title' | 'create_date'
export interface ListSort {
  field: SortField
  /** 1 is ascending, -1 descending, as PrimeVue counts it. */
  order: 1 | -1
}

const LAYOUT_KEY = 'teedy_document_view_mode'
const PAGE_SIZE_KEY = 'teedy_document_page_size'
const SORT_COLUMNS: Record<SortField, number> = { title: 1, create_date: 3 }

/**
 * What the document list shows and what is selected in it, the same for every layout.
 *
 * The search text and the tags stay in the tag filter store, which the navigation panel and the top bar share.
 */
export function useDocumentListState() {
  const tf = useTagFilterStore()

  // ── Filters ──
  const assignedToMe = useAddressSwitch('workflow')
  const favorites = useAddressSwitch('favorites')

  /** A switch of the list that is also a parameter of the address, where only the value "me" counts. */
  function useAddressSwitch(name: 'workflow' | 'favorites'): Ref<boolean> {
    const route = useRoute()
    const router = useRouter()
    const on = ref(false)
    watch(
      () => route.query[name],
      (value) => {
        on.value = value === 'me'
        if (value === undefined || value === 'me') return
        // Without this the address would go on naming a filter that the list does not apply.
        const query = { ...route.query }
        delete query[name]
        router.replace({ name: 'documents', query })
      },
      { immediate: true },
    )
    watch(on, (next) => {
      if (next === (route.query[name] === 'me')) return
      router.replace({ name: 'documents', query: addressQuery() })
    })
    return on
  }

  /** The present filters as the parameters of the list's address. */
  function addressQuery(): Record<string, string> {
    // The store carries the switches over from the present address, so they are set anew here.
    const { workflow: _workflow, favorites: _favorites, ...query } = tf.buildFilterQuery()
    if (assignedToMe.value) query.workflow = 'me'
    if (favorites.value) query.favorites = 'me'
    return query
  }

  const hasAnyFilter = computed(() => tf.hasActiveFilters || assignedToMe.value || favorites.value)

  // ── Order, page, layout ──
  const sort = ref<ListSort>({ field: 'create_date', order: -1 })
  const offset = ref(0)
  const pageSize = ref(clampPageSize(Number(readDeviceSetting(PAGE_SIZE_KEY) ?? DEFAULT_PAGE_SIZE)))
  const layout = ref(storedLayout())

  watch(pageSize, (size) => writeDeviceSetting(PAGE_SIZE_KEY, String(size)))
  watch(layout, (next) => writeDeviceSetting(LAYOUT_KEY, next))
  watch([() => tf.combinedSearch, () => tf.tagMode, assignedToMe, favorites, sort, pageSize], () => {
    offset.value = 0
  })

  // ── The page ──
  const { data, isLoading, isError, refetch } = useQuery<DocumentListResponse>({
    queryKey: computed(() => [
      ...queryKeys.documents(),
      {
        search: tf.combinedSearch,
        tagMode: tf.tagMode,
        workflowMe: assignedToMe.value,
        favoritesMe: favorites.value,
        offset: offset.value,
        limit: pageSize.value,
        sortField: sort.value.field,
        sortOrder: sort.value.order,
      },
    ]),
    // The signal gives up a request that a newer one has overtaken.
    queryFn: ({ signal }) =>
      listDocuments(
        {
          limit: pageSize.value,
          offset: offset.value,
          sort_column: SORT_COLUMNS[sort.value.field],
          asc: sort.value.order === 1,
          search: tf.combinedSearch || undefined,
          'search[tagMode]': tf.selectedTagIds.size > 1 ? tf.tagMode : undefined,
          'search[searchworkflow]': assignedToMe.value ? 'me' : undefined,
          favorites: favorites.value ? 'me' : undefined,
        },
        { signal },
      ).then((response) => response.data),
    placeholderData: keepPreviousData,
  })
  useClampedOffset(data, isLoading, offset, pageSize)

  const documents = computed(() => data.value?.documents ?? [])
  const total = computed(() => data.value?.total ?? 0)

  // ── Filter by title, within the loaded page ──
  const titleFilter = ref('')
  const visible = computed(() => {
    const part = titleFilter.value.trim().toLowerCase()
    return part ? documents.value.filter(({ title }) => (title ?? '').toLowerCase().includes(part)) : documents.value
  })

  // ── Selection ──
  // Held by id: the documents themselves are replaced whenever the list is read again.
  const selectedIds = ref<ReadonlySet<string>>(new Set())
  const selected = computed(() => documents.value.filter(({ id }) => selectedIds.value.has(id)))
  /** How many selected documents the title filter hides. */
  const hiddenSelected = computed(
    () => selected.value.length - visible.value.filter(({ id }) => selectedIds.value.has(id)).length,
  )

  function setSelected(ids: Iterable<string>) {
    const wanted = new Set(ids)
    selectedIds.value = new Set(documents.value.map(({ id }) => id).filter((id) => wanted.has(id)))
  }

  function toggle(id: string) {
    const next = new Set(selectedIds.value)
    if (!next.delete(id)) next.add(id)
    setSelected(next)
  }

  /** Selects exactly the shown documents, or nothing. */
  function selectAllVisible(on = true) {
    setSelected(on ? visible.value.map(({ id }) => id) : [])
  }

  function clearSelection() {
    selectedIds.value = new Set()
  }

  function deselect(ids: Iterable<string>) {
    const done = new Set(ids)
    setSelected([...selectedIds.value].filter((id) => !done.has(id)))
  }

  watch(documents, () => {
    titleFilter.value = ''
    // Nothing may be changed that is not on the page.
    setSelected(selectedIds.value)
  })

  return {
    assignedToMe,
    favorites,
    titleFilter,
    hasAnyFilter,
    addressQuery,
    sort,
    offset,
    pageSize,
    layout,
    documents,
    visible,
    total,
    isLoading,
    isError,
    refetch,
    selectedIds,
    selected,
    hiddenSelected,
    setSelected,
    toggle,
    selectAllVisible,
    clearSelection,
    deselect,
  }
}

export type DocumentListState = ReturnType<typeof useDocumentListState>

function storedLayout(): ListLayout {
  const stored = readDeviceSetting(LAYOUT_KEY)
  return LIST_LAYOUTS.find((layout) => layout === stored) ?? 'list'
}
