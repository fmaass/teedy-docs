<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter, useRoute } from 'vue-router'
import { useQuery, keepPreviousData, useQueryClient } from '@tanstack/vue-query'
import {
  listDocuments,
  getDocument,
  type DocumentListItem,
  type DocumentListResponse,
} from '../../api/document'
import { readShell } from '../../shellPreference'
import { useTagFilterStore } from '../../stores/tagFilter'
import { useDocumentTags } from '../../composables/useDocumentTags'
import TagQuickMenu from '../../components/TagQuickMenu.vue'
import type { DataTableSortEvent } from 'primevue/datatable'
import { useToast } from 'primevue/usetoast'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useConfirm } from 'primevue/useconfirm'
import EmptyState from '../../components/EmptyState.vue'
import ErrorState from '../../components/ErrorState.vue'
import DocumentSearchBar from '../../components/DocumentSearchBar.vue'
import SavedFilters from '../../components/SavedFilters.vue'
import TagFilterChips from '../../components/TagFilterChips.vue'
import SearchSynonymHint from '../../components/SearchSynonymHint.vue'
import ToggleButton from 'primevue/togglebutton'
import SelectButton from 'primevue/selectbutton'
import InputText from 'primevue/inputtext'
import IconField from 'primevue/iconfield'
import InputIcon from 'primevue/inputicon'
import Paginator from 'primevue/paginator'
import type { PageState } from 'primevue/paginator'
import DocumentTable from '../../components/DocumentTable.vue'
import DocumentGallery from '../../components/DocumentGallery.vue'
import DocumentSlideOver from '../../components/DocumentSlideOver.vue'
import BulkActionBar from '../../components/BulkActionBar.vue'
import TagReductionDialog from '../../components/TagReductionDialog.vue'
import type { TagReductionReport } from '../../api/tag'
import { updateDocument, deleteDocument, duplicateDocument } from '../../api/document'
import { getFileList, zipFilesBlob } from '../../api/file'
import { fetchWatchingThumbnails } from '../../api/thumbnailReadiness'
import { triggerBlobDownload } from '../../utils/download'
import { readDeviceSetting, writeDeviceSetting } from '../../utils/deviceStorage'
import { formatBytes } from '../../utils/formatters'
import { useAuthStore } from '../../stores/auth'
import {
  runBulk,
  buildAddTagParams,
  buildLanguageParams,
  type BulkResult,
} from '../../utils/bulkOps'
import { useClampedOffset } from '../../composables/useClampedOffset'
import { clampPageSize, DEFAULT_PAGE_SIZE, PAGE_SIZE_OPTIONS } from '../../utils/pagination'
import Select from 'primevue/select'
import { queryKeys, tagCountKeys } from '../../api/queryKeys'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const tf = useTagFilterStore()
const queryClient = useQueryClient()
const toast = useToast()
const { confirmDanger } = useConfirmDanger()
const confirm = useConfirm()
const auth = useAuthStore()
const { addTag, removeTag } = useDocumentTags()

// --- Pagination & sort state ---

// Items-per-page is user-selectable (#52) and persisted to localStorage exactly like
// the view mode below. The stored value is clamped to an allowed option on load so a
// stale/tampered value can never drive an out-of-range page size. Changing it resets
// the offset to page 1 (a smaller page would otherwise strand the offset past the end).
const PAGE_SIZE_KEY = 'teedy_document_page_size'
const pageSize = ref<number>(
  clampPageSize(Number(readDeviceSetting(PAGE_SIZE_KEY) ?? DEFAULT_PAGE_SIZE)),
)
watch(pageSize, (v) => {
  writeDeviceSetting(PAGE_SIZE_KEY, String(v))
  pageOffset.value = 0
})

const pageSizeOptions = PAGE_SIZE_OPTIONS.map((value) => ({ label: String(value), value }))

function onPageSizeChange(value: number | null) {
  if (value == null) return
  pageSize.value = clampPageSize(value)
}

const pageOffset = ref(0)
const sortField = ref<string>('create_date')
const sortOrder = ref<number>(-1)

// --- View mode (list | gallery) ---
//
// A pure RENDER mode over the SAME query/pagination/filter state — the table and
// the gallery consume identical `documents`, and one hoisted Paginator (below)
// drives `pageOffset` for both. Persisted to localStorage exactly like the tag
// panel's `teedy_tag_view_mode` so a user's choice survives reloads.
type DocumentViewMode = 'list' | 'gallery'
const VIEW_MODE_KEY = 'teedy_document_view_mode'
const viewMode = ref<DocumentViewMode>(
  readDeviceSetting(VIEW_MODE_KEY) === 'gallery' ? 'gallery' : 'list',
)
watch(viewMode, (v) => writeDeviceSetting(VIEW_MODE_KEY, v))

const viewModeOptions = computed(() => [
  { label: t('ui.view.list'), value: 'list', icon: 'pi pi-list' },
  { label: t('ui.view.gallery'), value: 'gallery', icon: 'pi pi-th-large' },
])

// "Assigned to me" workflow filter — sent as the typed search[searchworkflow]=me param, NOT folded
// into the free-text search. Restricts the list to documents whose current step targets the viewer.
//
// The toggle lives in component state (not the tagFilter store), but it MUST round-trip through the
// URL like every other filter dimension: the returnTo query carries `workflow=me`, and the documents
// route re-hydrates it on BOTH entry paths — an in-app Back (push(returnTo) changes route.query) and
// a cold URL load. Hydration is an immediate route-query watcher; only the scalar string "me"
// activates (arrays/empty/unknown are inactive), matching the store's canonicalization contract.
const workflowMe = ref(false)

// "Favorites" filter — sent as the typed favorites=me param. Restricts the list to the
// current user's favorited documents. Round-trips through the URL exactly like the workflow
// toggle so it composes with search/tags/pagination and survives Back/cold-load.
const favoritesMe = ref(false)

watch(
  () => route.query.favorites,
  (v) => {
    favoritesMe.value = v === 'me'
    // Canonicalize any invalid present value out of the URL (only the scalar "me" is valid),
    // surgically preserving the rest of the query (mirrors the workflow watcher below).
    if (v !== undefined && v !== 'me') {
      const rest = { ...route.query }
      delete rest.favorites
      router.replace({ name: 'documents', query: rest })
    }
  },
  { immediate: true },
)

watch(favoritesMe, (on) => {
  const active = route.query.favorites === 'me'
  if (on === active) return
  const query: Record<string, string> = { ...tf.buildFilterQuery() }
  if (workflowMe.value) query.workflow = 'me'
  if (on) query.favorites = 'me'
  else delete query.favorites
  router.replace({ name: 'documents', query })
})

watch(
  () => route.query.workflow,
  (v) => {
    workflowMe.value = v === 'me'
    // Canonicalize INVALID values away on entry: only the scalar "me" is valid.
    // Any other PRESENT value (unknown scalar, empty string, array, bare ?workflow)
    // must be rewritten out of the URL here — the toggle watcher below early-returns
    // for it (off == not-'me') and the store's rewrite only fires on tag/text/mode
    // changes, so without this replace an invalid value would sit in the URL
    // indefinitely.
    //
    // The replace is SURGICAL: the current route query minus the workflow key —
    // NEVER a rebuild from tf.buildFilterQuery(). On a cold load the tag store
    // defers tag-ID hydration until the tags request settles, so the serializer
    // is still empty at this moment; rebuilding from it would drop valid raw
    // params (?tags=a&workflow=them would lose tags=a). The store's own
    // hydration/canonicalization machinery handles the other dimensions on its
    // own schedule.
    if (v !== undefined && v !== 'me') {
      const rest = { ...route.query }
      delete rest.workflow
      router.replace({ name: 'documents', query: rest })
    }
  },
  { immediate: true },
)

// A user toggle drives the canonical URL: replace with the store's full query
// (which now preserves/omits `workflow=me` per the current route) plus this
// toggle's desired state. The guard keeps this from re-firing on hydration —
// only write when the URL doesn't already reflect the toggle.
watch(workflowMe, (on) => {
  const active = route.query.workflow === 'me'
  if (on === active) return
  const query: Record<string, string> = { ...tf.buildFilterQuery() }
  if (favoritesMe.value) query.favorites = 'me'
  if (on) query.workflow = 'me'
  else delete query.workflow
  router.replace({ name: 'documents', query })
})

// Only the new shell drops a search that was not confirmed when the list is left. The old one keeps
// waiting for the pause in the typing, as it always has.
function confirmSearch() {
  if (readShell() === 'new') tf.commitSearch()
}

const SORT_FIELD_MAP: Record<string, number> = { title: 1, create_date: 3 }

watch([() => tf.combinedSearch, () => tf.tagMode, workflowMe, favoritesMe], () => {
  pageOffset.value = 0
})

const { data: documentsData, isLoading, isError, refetch } = useQuery<DocumentListResponse>({
  queryKey: computed(() => [...queryKeys.documents(), {
    search: tf.combinedSearch,
    tagMode: tf.tagMode,
    workflowMe: workflowMe.value,
    favoritesMe: favoritesMe.value,
    offset: pageOffset.value,
    limit: pageSize.value,
    sortField: sortField.value,
    sortOrder: sortOrder.value,
  }]),
  // The signal TanStack Query hands the queryFn is forwarded to axios (#290): when the key
  // changes the superseded request is aborted in the browser, so no stale response can
  // overtake a newer one. Client-side only — the server-side search is not interrupted.
  queryFn: ({ signal }) =>
    listDocuments(
      {
        limit: pageSize.value,
        offset: pageOffset.value,
        sort_column: SORT_FIELD_MAP[sortField.value] ?? 3,
        asc: sortOrder.value === 1,
        search: tf.combinedSearch || undefined,
        'search[tagMode]': tf.selectedTagIds.size > 1 ? tf.tagMode : undefined,
        'search[searchworkflow]': workflowMe.value ? 'me' : undefined,
        favorites: favoritesMe.value ? 'me' : undefined,
      },
      { signal },
    ).then((r) => r.data),
  placeholderData: keepPreviousData,
})

const documents = computed(() => documentsData.value?.documents ?? [])
const totalCount = computed(() => documentsData.value?.total ?? 0)

// Is ANY filter dimension narrowing the list right now? (#308)
//
// The store's `hasActiveFilters` answers that for the dimensions the store owns —
// tags and free text. The two toggles above are COMPONENT-owned and deliberately
// outside it (other features read `hasActiveFilters` for tag-filter semantics, and
// folding these in would change what they mean), so the empty state ORs them back
// in here rather than in the store.
const hasAnyActiveFilter = computed(
  () => tf.hasActiveFilters || workflowMe.value || favoritesMe.value,
)

// --- Client-side quick filter (#53) ---
//
// A purely LOCAL, instant filter over the already-loaded page of results — it never
// hits the server and does not touch pagination or the server-side search. It narrows
// the visible rows by a case-insensitive substring match on the document title, so a
// user staring at a loaded page can zero in on a row without a round-trip. Cleared
// automatically whenever a new server result set arrives (a new page / search) so a
// stale local filter never hides a fresh page.
const quickFilter = ref('')

const visibleDocuments = computed(() => {
  const needle = quickFilter.value.trim().toLowerCase()
  if (!needle) return documents.value
  return documents.value.filter((d) => (d.title ?? '').toLowerCase().includes(needle))
})

watch(documents, () => {
  quickFilter.value = ''
})

// Bulk-deleting the last item of a page > 1 refetches with a now-stale offset and
// the server returns zero rows while total is still positive — a false-empty page
// with no paginator to escape. Clamp back to the last valid page when that happens.
useClampedOffset(documentsData, isLoading, pageOffset, pageSize)

// The single hoisted Paginator (rendered by this view) drives pagination for BOTH
// the table and the gallery — the tables no longer own a paginator. PageState.first
// is the new absolute offset.
function onPage(event: PageState) {
  pageOffset.value = event.first
}

function onSort(event: DataTableSortEvent) {
  sortField.value = (event.sortField as string) ?? 'create_date'
  sortOrder.value = event.sortOrder ?? -1
  pageOffset.value = 0
}

// --- Quick tagging context menu (#71) ---
//
// A compact popover (TagQuickMenu): a searchable tag select + top-5 most-used
// quick-add chips for ADD, and the doc's assigned tags as removable chips for
// REMOVE. Replaces the former full-tag-tree ContextMenu, which overflowed and got
// cut off. Add/remove reuse the shared useDocumentTags mutations.

// Bind the quick-tag menu to the LIVE list item by id, never a snapshot captured at
// right-click time (#142). The list is a reactive query that returns a NEW array of
// NEW objects on every refetch (adding/removing a tag invalidates and refetches it),
// so a captured object reference would keep rendering the tag set as it was when the
// menu opened. Deriving the document from the current `documents` by id keeps the
// menu's chips in sync with the refetched list.
const contextMenuDocId = ref<string | null>(null)
const contextMenu = ref()

const contextMenuDoc = computed(
  () => documents.value.find((d) => d.id === contextMenuDocId.value) ?? null,
)

function onDocContextMenu(event: Event, doc: DocumentListItem) {
  if (!(event instanceof MouseEvent)) return
  // Taking over right-click also takes away the browser's own menu — including
  // "Open link in new tab" and "Copy link address" for the title link. Shift+right-
  // click is the conventional escape hatch back to it, so that gesture is left
  // completely alone: no preventDefault, no popover (#194).
  if (event.shiftKey) return
  event.preventDefault()
  contextMenuDocId.value = doc.id
  contextMenu.value?.show(event)
}

async function quickAddTag(tagId: string) {
  const doc = contextMenuDoc.value
  if (!doc) return
  await addTag(doc.id, tagId)
}

async function quickRemoveTag(tagId: string) {
  const doc = contextMenuDoc.value
  if (!doc) return
  await removeTag(doc.id, tagId)
}

// --- Slide-over panel ---

const slideOverOpen = ref(false)
const slideOverDocId = ref<string | null>(null)

const { data: slideOverDoc, isLoading: slideOverLoading, error: slideOverError } = useQuery({
  queryKey: computed(() => queryKeys.document(slideOverDocId.value!)),
  // The id comes from the query's own key, not the live ref: this ['document', id] query is shared
  // with the document view, and a refetch of a document the panel has since moved away from must
  // still fetch THAT document, never the one the panel shows now.
  // Same thumbnail watch as the document view's queryFn: whichever observer mounted last owns the
  // shared query's function, so both must feed it.
  queryFn: ({ queryKey }) => fetchWatchingThumbnails(() => getDocument(queryKey[1]).then((r) => r.data)),
  enabled: computed(() => !!slideOverDocId.value && slideOverOpen.value),
})

watch(slideOverError, (err) => {
  // Only an OPEN pane's load can fail meaningfully. A late error — e.g. a
  // focus/reconnect detail refetch resolving 404 after we deleted the document and
  // closed the pane — must not turn a successful delete into a failed-to-load toast.
  if (!err || !slideOverOpen.value) return
  slideOverOpen.value = false
  toast.add({ severity: 'error', summary: t('ui.failed_to_load', { item: t('ui.item_document') }), life: 3000 })
})

function openSlideOver(doc: DocumentListItem) {
  slideOverDocId.value = doc.id
  slideOverOpen.value = true
}

const availableTagsForSlideOver = computed(() => {
  if (!slideOverDoc.value) return []
  const docTagIds = new Set(slideOverDoc.value.tags?.map((t) => t.id) ?? [])
  return tf.allTags.filter((t) => !docTagIds.has(t.id))
})

async function addTagToSlideOver(tagId: string) {
  if (!slideOverDoc.value || !tagId) return
  // addTag invalidates ['document', id]; the slide-over query refetches the
  // authoritative doc — no manual setQueryData with a client-built copy.
  await addTag(slideOverDoc.value.id, tagId, slideOverDoc.value)
}

async function removeTagFromSlideOver(tagId: string) {
  if (!slideOverDoc.value || !tagId) return
  await removeTag(slideOverDoc.value.id, tagId, slideOverDoc.value)
}

function buildFilterLabel(): string {
  const parts: string[] = []
  for (const tag of tf.selectedTags) parts.push(tag.name)
  if (tf.debouncedText.trim()) parts.push(`"${tf.debouncedText.trim()}"`)
  return parts.join(' · ')
}

// History state so the document view's in-app Back returns to the active filtered
// list (returnTo) and shows the filter context (filterLabel). Shared by both the
// slide-over "open full view" and the row double-click paths so double-click never
// drops the filter context.
function buildDocumentViewState() {
  // Merge the component-owned workflow key onto the store's canonical query so the
  // document view's Back returns to the list with the "Assigned to me" filter still
  // active — the store serializer preserves it too, but merging here keeps returnTo
  // correct even if the route query lags the toggle by a tick.
  const query = {
    ...tf.buildFilterQuery(),
    ...(workflowMe.value ? { workflow: 'me' } : {}),
    ...(favoritesMe.value ? { favorites: 'me' } : {}),
  }
  return {
    returnTo: router.resolve({ name: 'documents', query }).fullPath,
    filterLabel: buildFilterLabel() || undefined,
  }
}

function openFullView() {
  if (slideOverDoc.value) {
    router.push({
      name: 'document-view',
      params: { id: slideOverDoc.value.id },
      state: buildDocumentViewState(),
    })
  }
}

// Single-document delete from the slide-over. Deliberately NOT the bulk path
// (runBulkOp is bound to the multi-select `selectedDocs`); this deletes exactly
// the open document.
function deleteSlideOverDocument(id: string) {
  confirmDanger({
    message: t('ui.delete_document_confirm'),
    header: t('ui.delete_document'),
    accept: async () => {
      // Tear down this document's detail query BEFORE deleting so an in-flight
      // focus/reconnect refetch cannot resolve 404 afterwards: close the pane
      // (enabled → false, so no new fetch starts), cancel any in-flight fetch, then
      // drop the cached observer. Ordered so no window survives in which a late
      // response could land and fire the failed-to-load toast.
      slideOverOpen.value = false
      slideOverDocId.value = null
      await queryClient.cancelQueries({ queryKey: queryKeys.document(id) })
      queryClient.removeQueries({ queryKey: queryKeys.document(id) })
      try {
        await deleteDocument(id)
        queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
        queryClient.invalidateQueries({ queryKey: queryKeys.trash() })
        // A deleted document drops its tags off the sidebar/facet counts too.
        for (const key of tagCountKeys) queryClient.invalidateQueries({ queryKey: key })
        toast.add({ severity: 'success', summary: t('ui.document_deleted'), life: 2000 })
      } catch {
        toast.add({ severity: 'error', summary: t('ui.failed_delete_document'), life: 3000 })
      }
    },
  })
}

// Single- vs double-click: a native double-click fires two row-clicks first, so a
// naive single-click handler would flash the slide-over open before the dblclick
// navigation. Debounce the slide-over open and cancel it if a dblclick lands within
// the window — a clean double-click opens the full view with no stale slide-over.
const CLICK_DEBOUNCE_MS = 250
let pendingSingleClick: ReturnType<typeof setTimeout> | null = null

function openDocument(doc: DocumentListItem) {
  if (pendingSingleClick) clearTimeout(pendingSingleClick)
  pendingSingleClick = setTimeout(() => {
    pendingSingleClick = null
    openSlideOver(doc)
  }, CLICK_DEBOUNCE_MS)
}

function openDocumentFull(doc: DocumentListItem) {
  // Cancel any pending slide-over from the two preceding single-clicks.
  if (pendingSingleClick) {
    clearTimeout(pendingSingleClick)
    pendingSingleClick = null
  }
  // A slow double-click can land AFTER the 250 ms single-click timer already
  // fired and opened the slide-over. Cancelling the (now-null) timer is not
  // enough — close the slide-over so navigation never strands it open.
  slideOverOpen.value = false
  slideOverDocId.value = null
  // Carry the SAME returnTo/filterLabel state as the slide-over path so the
  // document view's Back returns to the active filtered list.
  router.push({
    name: 'document-view',
    params: { id: doc.id },
    state: buildDocumentViewState(),
  })
}

// No dangling debounce timer should survive teardown (navigation, filter change).
onBeforeUnmount(() => {
  if (pendingSingleClick) {
    clearTimeout(pendingSingleClick)
    pendingSingleClick = null
  }
})

// --- Bulk operations ---
//
// Teedy exposes no bulk document endpoint, so each bulk action fans out over the
// existing single-document endpoints (see src/utils/bulkOps.ts). We run the
// operation over the current selection, drive a progress bar, and report a
// per-document success/failure summary — ACL/permission failures surface as
// individual failures rather than aborting the batch.

const selectedDocs = ref<DocumentListItem[]>([])
const bulkProgress = ref<[number, number] | null>(null)
const bulkDownloading = ref(false)

// Documents dropping out of the current page (paging, refetch) must not linger in the
// selection OR the quick-tag context menu — reconcile both against what is rendered.
watch(documents, (docs) => {
  const visibleIds = new Set(docs.map((d) => d.id))
  // A right-clicked doc that leaves the refetched page (e.g. a tag toggle drops it out
  // of an active tag filter) must not leave the context menu lingering on a now-
  // unresolvable id — close it so it never shows a null/stale document (#142).
  if (contextMenuDocId.value !== null && !visibleIds.has(contextMenuDocId.value)) {
    contextMenu.value?.hide()
    contextMenuDocId.value = null
  }
  if (selectedDocs.value.length) {
    selectedDocs.value = selectedDocs.value.filter((d) => visibleIds.has(d.id))
  }
})

function clearSelection() {
  selectedDocs.value = []
}

// B2: gallery mode is browse/open-only (pinned) and exposes NO selection
// affordance. Any multi-selection made in the table must not survive a switch to
// gallery — otherwise the bulk toolbar (which renders solely from
// selectedDocs.length) would stay reachable while no way exists to change or clear
// the selection. Clear it on entry to gallery so no bulk-mutation control is
// reachable outside list mode.
watch(viewMode, (mode) => {
  if (mode === 'gallery') clearSelection()
})

function summariseBulk(result: BulkResult) {
  const succeeded = result.succeeded.length
  const failed = result.failed.length
  if (failed === 0) {
    toast.add({
      severity: 'success',
      summary: t('ui.bulk.done'),
      detail: t('ui.bulk.summary_ok', { count: succeeded }),
      life: 3000,
    })
  } else {
    toast.add({
      severity: succeeded ? 'warn' : 'error',
      summary: t('ui.bulk.done'),
      detail: t('ui.bulk.summary_partial', { ok: succeeded, failed }),
      life: 6000,
    })
  }
}

async function runBulkOp(op: (doc: DocumentListItem) => Promise<unknown>) {
  const docs = [...selectedDocs.value]
  if (!docs.length || bulkProgress.value) return
  bulkProgress.value = [0, docs.length]
  try {
    const result = await runBulk(docs, op, (done, total) => {
      bulkProgress.value = [done, total]
    })
    summariseBulk(result)
    clearSelection()
    queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
    // Bulk tag/language/delete changes which tags sit on which docs — stale the
    // sidebar/facet counts too.
    for (const key of tagCountKeys) queryClient.invalidateQueries({ queryKey: key })
  } finally {
    bulkProgress.value = null
  }
}

function bulkAddTag(tagId: string) {
  runBulkOp((doc) => updateDocument(doc.id, buildAddTagParams(doc, tagId)))
}

// --- Tag reduction (#293) ---
//
// Unlike every other bulk action this is ONE server call, not a fan-out: the rule ("a tag goes
// only when a tag below it is on the same document") is a question about the tag tree, which the
// server owns, and answering it per document from here would mean shipping a removal list back for
// the server to trust. The dialog previews first and removes only on its own confirm.
//
// It is mounted on demand rather than kept hidden, so the toolbar-less default list — the state
// every document-list visual baseline captures — carries none of its DOM.
const reduceVisible = ref(false)
/**
 * A SNAPSHOT of the selection taken when the dialog opens. The live selection is reconciled
 * against each refetched page, so a reduced document dropping out of an active tag filter would
 * otherwise pull its own title out of the report the user is reading.
 */
const reduceDocs = ref<{ id: string; title: string }[]>([])

function openTagReduction() {
  reduceDocs.value = selectedDocs.value.map((doc) => ({ id: doc.id, title: doc.title }))
  reduceVisible.value = true
}

function onTagsReduced(report: TagReductionReport) {
  if (!report.count) return
  queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
  // Tags moved off documents: the sidebar counts and facets are stale too.
  for (const key of tagCountKeys) queryClient.invalidateQueries({ queryKey: key })
}

function bulkSetLanguage(language: string) {
  runBulkOp((doc) => updateDocument(doc.id, buildLanguageParams(doc, language)))
}

function bulkDelete() {
  const count = selectedDocs.value.length
  if (!count) return
  confirmDanger({
    message: t('ui.bulk.delete_confirm', { count }),
    header: t('ui.bulk.delete'),
    accept: () => runBulkOp((doc) => deleteDocument(doc.id)),
  })
}

// Bulk duplicate (#294). Same fan-out shape as every other bulk action — the backend has
// no bulk endpoint — with one pre-flight step in front of it: duplicating charges the
// requester's storage quota per copy, so a batch that cannot fit is stopped BEFORE the
// first call rather than half-completed and reported as N failures.
//
// The estimate is deliberately BEST-EFFORT and is NOT the quota guard: it reads the
// caller's own quota snapshot, so a concurrent upload (another tab, the mobile app) can
// still win the race. DocumentDuplicationService re-checks under a lock on every copy and
// remains the authority; a copy that loses the race fails per-document exactly like any
// other bulk failure.
const bulkDuplicating = ref(false)

/**
 * Bytes the copies of `docs` will occupy, or null when the estimate cannot be taken.
 *
 * DocumentListItem carries no size (only `file_count`), so the sizes come from one
 * /file/list call per selected document — the same read fan-out bulkDownload does, and the
 * same DAO call (FileDao.getByDocumentId) the backend sums for its own quota check, so the
 * two totals agree.
 */
async function estimateDuplicateSize(docs: DocumentListItem[]): Promise<number | null> {
  try {
    const lists = await Promise.all(docs.map((doc) => getFileList(doc.id)))
    return lists.flat().reduce((total, file) => total + (file.size ?? 0), 0)
  } catch {
    // Fail OPEN: an unreadable file list must not block a duplicate the quota would have
    // allowed. The server-side check still refuses a genuinely over-quota copy.
    return null
  }
}

async function bulkDuplicate() {
  const docs = [...selectedDocs.value]
  // `bulkDuplicating` covers the await window below, during which no progress bar exists
  // yet to disable the bar — runBulkOp's own guard only starts once the loop does.
  if (!docs.length || bulkProgress.value || bulkDownloading.value || bulkDuplicating.value) return
  bulkDuplicating.value = true
  let required: number | null
  try {
    required = await estimateDuplicateSize(docs)
  } finally {
    bulkDuplicating.value = false
  }

  const user = auth.user
  if (required !== null && user) {
    // Mirrors the backend predicate exactly (DocumentDuplicationService): a negative quota
    // or usage is refused outright, and a quota of 0 leaves no headroom at all.
    const available = user.storage_quota - user.storage_current
    if (user.storage_quota < 0 || user.storage_current < 0 || required > available) {
      confirm.require({
        header: t('ui.bulk.duplicate'),
        message: t('ui.bulk.duplicate_quota', {
          required: formatBytes(required),
          available: formatBytes(Math.max(0, available)),
        }),
        icon: 'pi pi-exclamation-triangle',
        // Acknowledge-only: nothing can be proceeded with, so the second button is
        // suppressed rather than offered as a no-op choice.
        acceptProps: { label: t('ok'), severity: 'secondary' },
        rejectProps: { style: 'display: none' },
      })
      return
    }
  }

  // Serial by construction: runBulk awaits each copy before starting the next, which is
  // what keeps a large batch from stampeding the duplication service's global quota lock.
  runBulkOp((doc) => duplicateDocument(doc.id))
}

// Bulk ZIP download (#89b). No by-document ZIP endpoint exists, so we CLIENT-SIDE UNION:
// fetch each selected document's file list (one /file/list call per selected document) and
// POST the union of every file ID to the existing POST /file/zip. This zips EVERY file of
// every selected document, not just each document's main file.
async function bulkDownload() {
  const docs = [...selectedDocs.value]
  if (!docs.length || bulkDownloading.value || bulkProgress.value) return
  bulkDownloading.value = true
  try {
    const lists = await Promise.all(docs.map((doc) => getFileList(doc.id)))
    const fileIds = [...new Set(lists.flat().map((f) => f.id))]
    if (!fileIds.length) {
      toast.add({ severity: 'warn', summary: t('ui.bulk.download_empty'), life: 3000 })
      return
    }
    const blob = await zipFilesBlob(fileIds)
    triggerBlobDownload(blob, 'documents.zip')
  } catch {
    toast.add({ severity: 'error', summary: t('ui.bulk.download_failed'), life: 4000 })
  } finally {
    bulkDownloading.value = false
  }
}
</script>

<template>
  <div class="doc-list-page">
    <!-- The screen shows no title of its own; this names it for assistive technology in every state. -->
    <h1 class="p-hidden-accessible">{{ t('ui.documents') }}</h1>
    <!-- Address bar -->
    <div class="address-bar">
      <DocumentSearchBar
        v-model="tf.searchText"
        :has-active-filters="tf.hasActiveFilters"
        :total-count="totalCount"
        @clear="tf.clearFilters()"
        @confirm="confirmSearch"
      />

      <TagFilterChips
        :selected-tags="tf.selectedTags"
        :excluded-tags="tf.excludedTags"
        :related-tags="tf.relatedTags"
        @remove-tag="tf.removeTag($event)"
        @toggle-tag="tf.toggleTag($event)"
      />

      <SearchSynonymHint :search-text="tf.debouncedText" :tags="tf.allTags" />

      <div class="wf-filter-row">
        <ToggleButton
          v-model="workflowMe"
          :onLabel="t('ui.workflow.assigned_to_me')"
          :offLabel="t('ui.workflow.assigned_to_me')"
          onIcon="pi pi-sitemap"
          offIcon="pi pi-sitemap"
          size="small"
        />
        <ToggleButton
          v-model="favoritesMe"
          :onLabel="t('ui.favorite.filter')"
          :offLabel="t('ui.favorite.filter')"
          onIcon="pi pi-star-fill"
          offIcon="pi pi-star"
          size="small"
        />
        <SavedFilters />
        <SelectButton
          :model-value="viewMode"
          :options="viewModeOptions"
          optionLabel="label"
          optionValue="value"
          dataKey="value"
          :allowEmpty="false"
          size="small"
          :aria-label="t('ui.view.toggle_label')"
          class="view-mode-toggle"
          @update:model-value="(v: DocumentViewMode) => { if (v) viewMode = v }"
        >
          <template #option="{ option }">
            <i :class="option.icon" aria-hidden="true" />
            <span class="view-mode-label">{{ option.label }}</span>
          </template>
        </SelectButton>
        <Select
          :model-value="pageSize"
          :options="pageSizeOptions"
          optionLabel="label"
          optionValue="value"
          size="small"
          :aria-label="t('ui.view.per_page_label')"
          class="per-page-select"
          @update:model-value="onPageSizeChange"
        >
          <template #value="{ value }">
            {{ t('ui.view.per_page', { count: value }) }}
          </template>
        </Select>
      </div>
    </div>

    <!-- Bulk action toolbar. Render-guarded on list mode (B2): gallery is
         browse/open-only, so the toolbar is structurally unreachable there — the
         clear-on-entry watcher below is belt-and-suspenders, not the sole guard. -->
    <div v-if="viewMode === 'list' && selectedDocs.length" class="bulk-bar-wrap">
      <BulkActionBar
        :count="selectedDocs.length"
        :tags="tf.allTags"
        :progress="bulkProgress"
        :downloading="bulkDownloading"
        @add-tag="bulkAddTag"
        @reduce-tags="openTagReduction"
        @set-language="bulkSetLanguage"
        @download="bulkDownload"
        @duplicate="bulkDuplicate"
        @delete="bulkDelete"
        @clear="clearSelection"
      />
    </div>

    <!-- Tag reduction (#293), mounted only while it is open: the default list state — the one
         every document-list visual baseline captures — carries none of this. -->
    <TagReductionDialog
      v-if="reduceVisible"
      :documents="reduceDocs"
      @close="reduceVisible = false"
      @reduced="onTagsReduced"
    />

    <!-- Document list / gallery — both render the SAME paginated result set. -->
    <div class="doc-area">
      <!-- Client-side quick filter: instantly narrows the loaded page by title (#53). -->
      <div v-if="documents.length" class="quick-filter-row">
        <IconField>
          <InputIcon class="pi pi-filter" />
          <InputText
            v-model="quickFilter"
            :placeholder="t('ui.quick_filter.placeholder')"
            :aria-label="t('ui.quick_filter.aria_label')"
            class="quick-filter-input"
            size="small"
          />
        </IconField>
        <span v-if="quickFilter.trim()" class="quick-filter-count">
          {{ t('ui.quick_filter.count', { visible: visibleDocuments.length, total: documents.length }) }}
        </span>
      </div>

      <template v-if="documents.length || isLoading">
        <DocumentTable
          v-if="viewMode === 'list'"
          v-model:selection="selectedDocs"
          selectable
          :documents="visibleDocuments"
          :totalRecords="totalCount"
          :rows="pageSize"
          :first="pageOffset"
          :loading="isLoading"
          :sortField="sortField"
          :sortOrder="sortOrder"
          @row-click="openDocument"
          @row-dblclick="openDocumentFull"
          @row-context-menu="onDocContextMenu"
          @sort="onSort"
        />

        <DocumentGallery
          v-else
          :documents="visibleDocuments"
          :loading="isLoading"
          @card-click="openDocument"
          @card-dblclick="openDocumentFull"
          @card-open-full="openDocumentFull"
          @card-context-menu="onDocContextMenu"
        />

        <!-- One hoisted Paginator serves BOTH modes (the tables no longer own one). -->
        <Paginator
          v-if="totalCount > pageSize"
          :first="pageOffset"
          :rows="pageSize"
          :totalRecords="totalCount"
          class="doc-paginator"
          @page="onPage"
        />
      </template>

      <ErrorState v-else-if="isError" @retry="refetch()" />

      <!-- "Add your first document" is offered ONLY when nothing is filtering the list.
           Under a filter it is an invitation the user cannot act on: a newly created
           document is neither assigned to the viewer (workflow assignment is
           route-model-driven, never set at creation) nor favorited, so it can never
           join a `workflow=me` / `favorites=me` result set — the user clicks, creates a
           document, and the list is empty again (#308). -->
      <EmptyState
        v-else
        icon="pi pi-inbox"
        :message="hasAnyActiveFilter ? t('ui.no_documents_match') : t('ui.no_documents_yet')"
        :action-label="hasAnyActiveFilter ? undefined : t('ui.add_first_document')"
        @action="router.push({ name: 'document-add' })"
      />
    </div>

    <TagQuickMenu
      ref="contextMenu"
      :document="contextMenuDoc"
      :all-tags="tf.allTags"
      :tag-counts="tf.tagCounts"
      @add-tag="quickAddTag"
      @remove-tag="quickRemoveTag"
    />

    <DocumentSlideOver
      v-model:visible="slideOverOpen"
      :loading="slideOverLoading"
      :document="slideOverDoc ?? null"
      :available-tags="availableTagsForSlideOver"
      @add-tag="addTagToSlideOver"
      @remove-tag="removeTagFromSlideOver"
      @open-full-view="openFullView"
      @edit-document="(id: string) => router.push({ name: 'document-edit', params: { id } })"
      @delete-document="deleteSlideOverDocument"
    />
  </div>
</template>

<style scoped>
.doc-list-page {
  display: flex;
  flex-direction: column;
  height: 100%;
}

/* --- Address bar --- */

.address-bar {
  padding: 0.75rem 1.5rem 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  flex-shrink: 0;
}

/* The synonym hint's live region stays in the DOM while empty; it must not add a gap row then. */
.address-bar > .synonym-hint:empty {
  margin-top: -0.5rem;
}

/* --- Workflow filter --- */

.wf-filter-row {
  display: flex;
  /* The filter controls (the workflow/favorites toggles, saved-filters, and the
     view-mode + page-size selects) are wider together than a phone-width bar. Without
     wrapping, the row spilled past the viewport and scrolled sideways with the last
     control clipped off the right edge, while the labelled buttons squeezed their text
     onto two lines ("Saved filters" over two rows) (#67). Wrapping to a second row lets
     each control keep its natural width and stay whole and on-screen; `flex-shrink: 0`
     on the children stops a button shrinking its label instead of moving to the next
     row. At desktop width the controls fit one row, so neither rule changes anything. */
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}

.wf-filter-row > * {
  flex-shrink: 0;
}

/* --- Bulk action toolbar --- */

.bulk-bar-wrap {
  padding: 0 1.5rem;
  flex-shrink: 0;
}

/* --- Client-side quick filter --- */

.quick-filter-row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
}

.quick-filter-input {
  width: 16rem;
  max-width: 100%;
}

.quick-filter-count {
  color: var(--p-text-muted-color);
  font-size: 0.85rem;
}

/* --- Document area --- */

.doc-area {
  flex: 1;
  overflow-y: auto;
  padding: 0.75rem 1.5rem 1.5rem;
}

@media (max-width: 1024px) {
  .address-bar { padding: 0.75rem 1rem 0; }
  .bulk-bar-wrap { padding: 0 1rem; }
  .doc-area { padding: 0.75rem 1rem 1rem; }

  /* #277: the quick filter is the first child of the scrolling .doc-area, so on a phone
     it scrolled out of view with the list — exactly what the reporter's screenshots show.
     Pinning it sticky against .doc-area (the one scroll container it lives in) keeps it
     reachable while the list scrolls, without a floating duplicate. Mobile breakpoint
     only: on desktop the taller viewport keeps it a scroll-flick away, and the desktop
     layout must not change. The margin→padding swap keeps its resting geometry
     pixel-identical (the 0.75rem gap below moves inside the box) while giving the pinned
     row an opaque body-coloured surface, so rows slide under it instead of showing through
     the transparent gap. Deliberately NO negative top margin to cover .doc-area's thin
     top-padding band (rows show faintly through it while scrolling, the standard sticky
     look): Chrome applies the sticky inset to the margin edge, so a negative top margin
     permanently pushes the row down by its own magnitude even at scrollTop 0 — measured
     +12px at rest — which is exactly the resting-layout change this rule must not make. */
  .quick-filter-row {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--p-surface-50);
    margin-bottom: 0;
    padding-bottom: 0.75rem;
  }
  .dark-mode .quick-filter-row {
    background: var(--p-surface-950);
  }
}

/* #272: at phone width the page-size control wrapped organically but kept its natural
   width, so it sat on a short line with dead space to its right while the document list
   went without that width. Below the app's existing 640px breakpoint (shared with
   DocumentEdit, DocumentView and SettingsMetadata) it takes its own full-width row, so
   the list reclaims the width on the screens that have the least to spare. Above 640px no
   rule applies and the desktop toolbar is unchanged. */
@media (max-width: 640px) {
  .wf-filter-row .per-page-select { flex-basis: 100%; }
}
</style>
