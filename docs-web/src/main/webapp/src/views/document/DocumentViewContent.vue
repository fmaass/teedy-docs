<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch, defineAsyncComponent } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useQueryClient } from '@tanstack/vue-query'
import DOMPurify from 'dompurify'
import { deleteFile, renameFile, setRotation, reorderFiles, getFileList, moveFile } from '../../api/file'
import { queryKeys } from '../../api/queryKeys'
import { shouldPoll, createProcessingPoller } from '../../utils/fileProcessing'
import { displayName } from '../../utils/fileName'
import {
  listDocuments,
  updateDocument,
  setDocumentCover,
  clearDocumentCover,
  buildRelationsParams,
  swapRelation,
  type DocumentListItem,
} from '../../api/document'
import EmptyState from '../../components/EmptyState.vue'
import FileVersionsDialog from '../../components/FileVersionsDialog.vue'
import Button from 'primevue/button'
import AutoComplete from 'primevue/autocomplete'
import Dialog from 'primevue/dialog'
import Popover from 'primevue/popover'
import SelectButton from 'primevue/selectbutton'
import Select from 'primevue/select'
import FileListTable from '../../components/FileListTable.vue'
import type { FileActionTarget } from '../../components/FileActionMenu.vue'
import FileExtraActions from '../../components/FileExtraActions.vue'
import FilePreviewDialog, { type PreviewFile } from '../../components/FilePreviewDialog.vue'
import SearchHelpContent from '../../components/SearchHelpContent.vue'
import { useToast } from 'primevue/usetoast'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { usePreviewQueue } from '../../composables/usePreviewQueue'
import { useAuthStore } from '../../stores/auth'
import { useRelationSortStore } from '../../stores/relationSort'
import { formatDate } from '../../utils/formatters'
import {
  sortRelations,
  type RelationSortDirection,
  type RelationSortField,
} from '../../utils/relationSort'
import { injectDocument } from './documentKey'
import { injectAccessCounts } from './accessCountsKey'
import { fileAccessCountMap } from '../../composables/useAccessCounts'
import { useDocumentUpload } from './useDocumentUpload'
import { useFileGrid } from './useFileGrid'
import DocumentFileGrid from './DocumentFileGrid.vue'
import DocumentFileUpload from './DocumentFileUpload.vue'

// pdf.js (~pulled in by PdfViewer) is heavy and only needed when a PDF file is
// actually displayed, so the viewer is loaded on demand into its own chunk.
const PdfViewer = defineAsyncComponent(() => import('../../components/PdfViewer.vue'))

const doc = injectDocument()

// #300 — the CALLING user's own per-file counts, indexed by file id. The one query lives in
// DocumentView; this tab only reads it, so the file panel adds no request of its own however many
// files it renders. Undefined per file until the counts resolve, which is what makes the badge
// render nothing instead of a premature zero.
const accessCounts = injectAccessCounts()
const fileAccessCounts = computed(() => fileAccessCountMap(accessCounts.value))
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const toast = useToast()
const { confirmDanger } = useConfirmDanger()
const queryClient = useQueryClient()
const authStore = useAuthStore()
const relationSortStore = useRelationSortStore()

// Grid⇄list toggle for the file view. Grid is the default; the choice is remembered
// per user (localStorage) so two accounts sharing a browser keep independent
// preferences. The stored value is validated on read so a stale/tampered entry can
// only ever resolve to a valid mode.
const FILE_VIEW_MODE_KEY = 'teedy_file_view_mode'
type FileViewMode = 'grid' | 'list'
function fileViewStorageKey() {
  return `${FILE_VIEW_MODE_KEY}:${authStore.username}`
}
const fileViewMode = ref<FileViewMode>(
  localStorage.getItem(`${FILE_VIEW_MODE_KEY}:${authStore.username}`) === 'list' ? 'list' : 'grid',
)
watch(fileViewMode, (v) => localStorage.setItem(fileViewStorageKey(), v))
const fileViewOptions = computed(() => [
  { label: t('ui.file_view.grid'), value: 'grid' as FileViewMode, icon: 'pi pi-th-large' },
  { label: t('ui.file_view.list'), value: 'list' as FileViewMode, icon: 'pi pi-list' },
])

const sanitizedDescription = computed(() => {
  if (!doc.value?.description) return ''
  return DOMPurify.sanitize(doc.value.description)
})

// Custom metadata fields that actually carry a value on this document.
const metadataFields = computed(() =>
  (doc.value?.metadata ?? []).filter((m) => m.value != null && m.value !== ''),
)

function formatMetadataValue(field: { type: string; value?: unknown }) {
  if (field.type === 'BOOLEAN') {
    return field.value ? t('yes') : t('no')
  }
  if (field.type === 'DATE') {
    return formatDate(Number(field.value))
  }
  return String(field.value)
}

// --- Related documents ---
// getDocument returns BOTH directions in `relations`: source=true is an outgoing relation
// this document owns (removable here); source=false is incoming, owned by the OTHER document
// (shown read-only — it must be removed from its source document's view).
//
// Both groups are projected through ONE order (#296). The reader picks it once and it follows
// them from document to document for the session (`useRelationSortStore`).
//
// Until they do, the arrays are handed through UNSORTED. The backend already orders by title —
// `RelationDao.getByDocumentId` ends in `order by d.DOC_TITLE_C` — but in the DATABASE's
// collation, and re-collating that in the browser on mount would silently overrule the server on
// exactly the case/accent pairs where the two disagree. A default that quietly reorders is not a
// default. The collator therefore runs only for an explicit choice.
function projectRelations(source: boolean) {
  const list = (doc.value?.relations ?? []).filter((r) => r.source === source)
  const sort = relationSortStore.sort
  return sort ? sortRelations(list, sort.field, sort.direction) : list
}
const outgoingRelations = computed(() => projectRelations(true))
const incomingRelations = computed(() => projectRelations(false))

// The control is offered only where it has something to reorder. The relations block renders
// for EVERY writable document — including one with no relations at all — so an unconditional
// control would put a dead affordance on that (screenshot-captured) surface. One relation per
// direction is the same case: nothing to reorder, whichever way it points.
const showRelationSort = computed(
  () => outgoingRelations.value.length > 1 || incomingRelations.value.length > 1,
)
// The neutral state is a real OPTION, not a placeholder on an empty model value: a placeholder
// is a one-way door (nothing to click to get back), and PrimeVue's Select renders a null-valued
// option as no-selection anyway. Same shape as the file grid's `manual` entry next door — hence a
// string sentinel in the control, mapped to the store's `null` here rather than bound to it.
const RELATION_SORT_SERVER = 'server'
// `field:direction`, the same key shape the file grid's sort uses — one option per criterion and
// way round, so the neutral entry and the orderings live in ONE flat list the Select can render.
type RelationSortKey = typeof RELATION_SORT_SERVER | `${RelationSortField}:${RelationSortDirection}`

const relationSortKey = computed<RelationSortKey>({
  get: () => {
    const sort = relationSortStore.sort
    // The assertion is the same one the grid's key does on the way back (`split(':') as [...]`):
    // TypeScript widens an interpolated string to `string`, and this is the single place the two
    // halves are joined.
    return sort ? (`${sort.field}:${sort.direction}` as RelationSortKey) : RELATION_SORT_SERVER
  },
  set: (key: RelationSortKey) => {
    if (key === RELATION_SORT_SERVER) {
      relationSortStore.sort = null
      return
    }
    const [field, direction] = key.split(':') as [RelationSortField, RelationSortDirection]
    relationSortStore.sort = { field, direction }
  },
})
// Creation date is the LINKED document's own (`relations[].create_date`, joined server-side), not
// the date this document was linked to it: the reporter reads these lists to find the oldest or
// newest of the documents on the other end.
const relationSortOptions = computed(() => [
  { value: RELATION_SORT_SERVER as RelationSortKey, label: t('ui.relations.sort_default') },
  { value: 'title:asc' as RelationSortKey, label: t('ui.relations.sort_title_asc') },
  { value: 'title:desc' as RelationSortKey, label: t('ui.relations.sort_title_desc') },
  { value: 'create_date:asc' as RelationSortKey, label: t('ui.relations.sort_created_asc') },
  { value: 'create_date:desc' as RelationSortKey, label: t('ui.relations.sort_created_desc') },
])

const relationSearchResults = ref<DocumentListItem[]>([])
// The relation typeahead runs the query through `GET /document/list`, so it accepts the FULL
// search syntax the main search bar documents — `tag:`, `by:`, `after:` and the rest (#309).
// Nothing on the row said so, hence the same help popover the search bar offers, sharing its body
// component so the operator list has one source.
const relationHelpPanel = ref<InstanceType<typeof Popover> | null>(null)
function toggleRelationHelp(event: Event) {
  relationHelpPanel.value?.toggle(event)
}
const selectedRelationTarget = ref<DocumentListItem | null>(null)
const savingRelation = ref(false)

async function completeRelationSearch(event: { query: string }) {
  const query = event.query.trim()
  if (!query || !doc.value) {
    relationSearchResults.value = []
    return
  }
  try {
    const { data } = await listDocuments({ search: query, limit: 10 })
    // Exclude self and any document already related (either direction).
    const relatedIds = new Set((doc.value.relations ?? []).map((r) => r.id))
    relationSearchResults.value = data.documents.filter(
      (d) => d.id !== doc.value!.id && !relatedIds.has(d.id),
    )
  } catch {
    relationSearchResults.value = []
  }
}

// Submit the FULL surviving outgoing id list (buildRelationsParams sends title + language,
// which the backend requires, and relations_reset=true when the list is empty). Only outgoing
// relations are reconciled by the backend — incoming ones are untouched.
async function saveOutgoing(outgoingIds: string[]) {
  if (!doc.value) return
  const sourceId = doc.value.id
  // Delta of affected TARGETS, captured before the refetch replaces doc.value: an added
  // or removed target's own detail (its incoming list) changes with this mutation, so a
  // cached target view would render stale relations on in-app navigation if only the
  // source were invalidated.
  const prevIds = new Set(outgoingRelations.value.map((r) => r.id))
  const nextIds = new Set(outgoingIds)
  const affectedTargetIds = [
    ...outgoingIds.filter((id) => !prevIds.has(id)),
    ...[...prevIds].filter((id) => !nextIds.has(id)),
  ]
  savingRelation.value = true
  try {
    await updateDocument(
      sourceId,
      buildRelationsParams(doc.value.title, doc.value.language, outgoingIds),
    )
    queryClient.invalidateQueries({ queryKey: ['document', sourceId] })
    for (const id of affectedTargetIds) {
      queryClient.invalidateQueries({ queryKey: ['document', id] })
    }
    toast.add({ severity: 'success', summary: t('ui.relations.saved'), life: 2000 })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.relations.failed_save'), life: 3000 })
  } finally {
    savingRelation.value = false
  }
}

async function handleAddRelation() {
  if (!selectedRelationTarget.value) return
  const ids = [...outgoingRelations.value.map((r) => r.id), selectedRelationTarget.value.id]
  await saveOutgoing(ids)
  selectedRelationTarget.value = null
  relationSearchResults.value = []
}

/**
 * Reverse a relation's direction (#191). The row is passed in its displayed orientation: an
 * outgoing row reads this document -> the related one, an incoming row the other way round, and
 * the endpoint always takes the pair in its CURRENT orientation. Both documents' details change
 * (the link leaves one outgoing list and joins the other's), so both are invalidated.
 *
 * WRITE on the counterpart document is unknown to the client — `doc.writable` describes only this
 * document — so the server is the sole authority and a refusal surfaces as an error toast.
 */
async function handleSwapRelation(relation: { id: string; title: string; source: boolean }) {
  if (!doc.value?.writable) return
  const documentId = doc.value.id
  const fromId = relation.source ? documentId : relation.id
  const toId = relation.source ? relation.id : documentId
  savingRelation.value = true
  try {
    await swapRelation(fromId, toId)
    queryClient.invalidateQueries({ queryKey: queryKeys.document(documentId) })
    queryClient.invalidateQueries({ queryKey: queryKeys.document(relation.id) })
    toast.add({ severity: 'success', summary: t('ui.relations.swapped'), life: 2000 })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.relations.failed_swap'), life: 3000 })
  } finally {
    savingRelation.value = false
  }
}

function confirmRemoveRelation(relation: { id: string; title: string }) {
  confirmDanger({
    message: t('ui.relations.remove_confirm', { title: relation.title }),
    header: t('ui.relations.remove'),
    icon: 'pi pi-link',
    accept: async () => {
      const ids = outgoingRelations.value.map((r) => r.id).filter((id) => id !== relation.id)
      await saveOutgoing(ids)
    },
  })
}

const versionsDialogVisible = ref(false)
const versionsFileId = ref<string | null>(null)
const versionsFileName = ref('')

function showVersions(file: { id: string; name: string | null }) {
  versionsFileId.value = file.id
  versionsFileName.value = displayName(file.name, t)
  versionsDialogVisible.value = true
}

const documentUpload = useDocumentUpload(doc)

// Persisted, non-destructive image rotation, per file. The server bakes the rotation into the
// served `_web` raster, so we do NOT apply any CSS transform to the image (that would double-rotate).
// The stored rotation drives only (i) the absolute value computed on a rotate click and (ii) the
// `?v=<rotation>` cache-bust key on the image URL. In-flight rotations are tracked so the URL and
// the button stay disabled until the query refetch replaces `doc.value` with the persisted value.
const pendingRotation = ref<Record<string, number>>({})
const rotating = ref<Record<string, boolean>>({})

// The rotation to render/cache-bust with: the optimistic in-flight value if present, else the
// persisted server value on the file.
function effectiveRotation(file: { id: string; rotation?: number }): number {
  return pendingRotation.value[file.id] ?? file.rotation ?? 0
}

async function persistRotation(file: { id: string; rotation?: number }, next: number) {
  const normalized = ((next % 360) + 360) % 360
  pendingRotation.value[file.id] = normalized
  rotating.value[file.id] = true
  try {
    await setRotation(file.id, normalized)
    // Invalidate BOTH the document detail (this view's files[].rotation + cache-bust) AND the
    // documents list (gallery/table/slide-over rows carry file_rotation and a cache-busted thumb
    // URL) so every consumer picks up the new rotation, not just this page.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.documents() }),
    ])
  } catch {
    toast.add({ severity: 'error', summary: t('ui.failed_rotate_file'), life: 3000 })
  } finally {
    // Drop the optimistic value: the refetched doc now carries the persisted rotation, and the
    // cache-bust key must follow the authoritative value from here on.
    delete pendingRotation.value[file.id]
    rotating.value[file.id] = false
  }
}

function rotateImageLeft(file: { id: string; rotation?: number }) {
  void persistRotation(file, effectiveRotation(file) + 270)
}

function rotateImageRight(file: { id: string; rotation?: number }) {
  void persistRotation(file, effectiveRotation(file) + 90)
}

function isImage(mime: string) {
  return mime.startsWith('image/')
}

// The safe in-app preview (#144). The list's double-click / icon, and the grid's generic
// card, all route here. They deliberately do NOT open the original file URL: the backend
// serves it as an attachment under a locked-down CSP (a stored-XSS control), so opening
// it only triggers a download. The dialog renders a derived, safe representation per type
// and keeps the original URL behind a single explicit Download control.
const previewVisible = ref(false)
const previewFile = ref<PreviewFile | null>(null)
function openPreview(file: PreviewFile) {
  previewFile.value = { id: file.id, name: file.name, mimetype: file.mimetype, rotation: file.rotation }
  previewVisible.value = true
}

// --- File deep link (#192) ---------------------------------------------------------
// `?file=<id>` on this route and the preview dialog are two views of ONE piece of state,
// kept in sync in both directions:
//
//   URL → preview  a known id opens the preview on that file as soon as the document's
//                  files have resolved; an unknown/stale id (deleted, or moved to another
//                  document) opens nothing, is cleared out of the URL and warns once.
//   preview → URL  opening writes the key, closing removes it — always by REPLACE, never
//                  push, exactly like the DocumentList filter params: a preview is a view
//                  of the current page, not a history entry of its own.
//
// The two directions feed each other (a replace re-fires the route watcher, which would
// re-open the preview, which would replace again), so BOTH writers are guarded by a
// value-equality check against the state the other side already holds. `syncFileParam` is
// the only place the URL is written, and it returns early when the URL already says what
// the app shows; `hydrateFromRoute` returns early when the preview already shows what the
// URL says.
//
// The query is edited SURGICALLY ({...route.query} minus/plus the one key) rather than
// rebuilt, so any other param on the route — present or future — survives untouched.

// The id whose "no such file" warning has already been shown. The clearing replace is
// asynchronous, so a document refetch can re-run the resolution while the dead id is still
// in the URL; without this the same dead link would toast on every refetch.
let warnedMissingId: string | null = null

// The `file` value this component last reconciled with, which distinguishes "the URL never
// carried a param" from "the URL carried one and it was taken away". Only the latter closes
// a preview. The same asynchrony is why: a refetch landing between the user opening the
// preview and the replace arriving would otherwise see no param yet and close the dialog
// the user had just opened.
let appliedFileParam: string | null = null

// The scalar `file` param, or undefined when absent OR malformed. Repeated params arrive as
// an array (?file=a&file=b) and name no single file, so they are inactive — and, like
// DocumentList's invalid filter values, canonicalized out of the URL rather than left to sit.
const fileParam = computed(() => {
  const raw = route.query.file
  return typeof raw === 'string' && raw ? raw : undefined
})

// Sentinel for a param that IS present but names no single file (repeated key, or bare
// `?file=`). It can never equal a target id, so such a value always gets rewritten instead
// of being mistaken for "absent" by the equality guard below and left in the URL forever.
const MALFORMED_FILE_PARAM = Symbol('malformed file param')

function currentFileParam(): string | undefined | typeof MALFORMED_FILE_PARAM {
  const raw = route.query.file
  if (raw === undefined) return undefined
  return typeof raw === 'string' && raw ? raw : MALFORMED_FILE_PARAM
}

// The target of a replace that has been issued but is not yet visible in `route`. Two
// distinct writers can ask for the SAME replacement in one tick — the missing-file branch
// clears the param and, by closing the stale preview, makes the preview watcher ask to
// clear it too — and a refetch arriving before the navigation settles re-runs the whole
// resolution against a URL that still holds the old value. Both would re-issue an identical
// replace. `undefined` means nothing is in flight; `null` is a real target ("remove the
// key"), which is why absence cannot be spelled as null here.
let pendingFileParam: string | null | undefined = undefined

function syncFileParam(fileId: string | null) {
  const current = currentFileParam()
  const target = fileId ?? undefined
  // Loop guard AND no-op guard: the URL already carries exactly this value, and nothing
  // this component asked for is outstanding any more.
  if (target === current) {
    pendingFileParam = undefined
    return
  }
  // The identical write is already on its way — asking twice changes nothing.
  if (pendingFileParam !== undefined && (pendingFileParam ?? undefined) === target) return
  pendingFileParam = fileId
  const query = { ...route.query }
  if (fileId) query.file = fileId
  else delete query.file
  router.replace({ name: 'document-view-content', params: route.params, query })
}

function hydrateFromRoute() {
  // A replace this component issued has landed — nothing is outstanding any more.
  if (pendingFileParam !== undefined && currentFileParam() === (pendingFileParam ?? undefined)) {
    pendingFileParam = undefined
  }
  // An unresolved document is not a missing file: wait for the detail query before judging
  // the id. `files` is always present on a loaded document.
  if (!doc.value) return
  const raw = route.query.file
  const id = fileParam.value
  if (!id) {
    // Malformed-but-present (array / empty) values are canonicalized away…
    if (raw !== undefined) syncFileParam(null)
    // …and a param this component had ALREADY applied, now gone (Back, or an in-app
    // navigation that dropped it), closes the preview it had opened. Writing the URL back
    // here is what the equality guard in syncFileParam prevents.
    if (appliedFileParam !== null && previewVisible.value) {
      previewVisible.value = false
      previewFile.value = null
    }
    appliedFileParam = null
    return
  }
  const file = (doc.value.files ?? []).find((f) => f.id === id)
  if (!file) {
    // The file the link named is gone (deleted, or moved to another document). The URL is
    // authoritative, so ANY preview closes here — not just one of this id. A navigation to
    // a dead link while file A is on screen must not leave A standing: the user would go on
    // reading A while the address bar names, and then disclaims, something else.
    if (previewVisible.value) {
      previewVisible.value = false
      previewFile.value = null
    }
    appliedFileParam = null
    syncFileParam(null)
    if (warnedMissingId !== id) {
      warnedMissingId = id
      toast.add({ severity: 'warn', summary: t('ui.file_view.link_not_found'), life: 4000 })
    }
    return
  }
  appliedFileParam = id
  // Already showing it — this is the arm of the guard that stops open→replace→open.
  if (previewVisible.value && previewFile.value?.id === id) return
  openPreview(file)
}

// Re-resolve on BOTH inputs: the param itself (cold load, in-app Back, a second deep link)
// and the document's file set (the cold-load case where the id arrives before the files,
// and a refetch that removes the previewed file).
watch(
  [() => route.query.file, () => doc.value?.id, () => (doc.value?.files ?? []).map((f) => f.id).join(',')],
  () => hydrateFromRoute(),
  { immediate: true },
)

// The other direction. Collapsing "which file is on screen" into one value keeps open,
// close and re-target on a single writer.
watch(
  () => (previewVisible.value ? (previewFile.value?.id ?? null) : null),
  (id) => syncFileParam(id),
)

// Commit an inline rename requested by the grid tile or the list. Both edit surfaces
// funnel through here — the single write boundary — so a read-only document (or a mid-
// edit permission flip to read-only) can never issue a rename, whatever opened the editor.
async function renameFileTo(fileId: string, name: string) {
  if (!doc.value?.writable) return
  const trimmed = name.trim()
  if (!trimmed) return
  try {
    await renameFile(fileId, trimmed)
    queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] })
    toast.add({ severity: 'success', summary: t('ui.file_renamed'), life: 2000 })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.failed_rename_file'), life: 3000 })
  }
}

const fileGrid = useFileGrid(doc, renameFileTo, (ids) => onReorderFiles(ids, 'grid'))
const { gridSortKey, gridSortOptions, confirmGridReorder, rollbackGridReorder } = fileGrid

// Reference to the list so a failed reorder can be rolled back deterministically at the
// component that owns the optimistic order (present only while the list view is mounted).
const fileListRef = ref<InstanceType<typeof FileListTable> | null>(null)

// Which view raised the reorder — the two own their optimistic order in different places
// (the list inside FileListTable, the grid in useFileGrid, because FileListTable is not
// mounted in grid mode), so confirm/rollback has to be routed rather than broadcast.
type ReorderSource = 'list' | 'grid'

// Persist an explicit drag reorder (the only order-persisting action) via the existing
// reorder endpoint. On success the refetch re-seeds the raising view from the authoritative
// order (so it survives reload); on failure that view rolls its optimistic order back to the
// last saved sequence — never a false "saved".
async function onReorderFiles(orderedIds: string[], source: ReorderSource = 'list') {
  const documentId = doc.value?.id
  if (!documentId) {
    // Nothing to persist against. The grid holds its in-flight lock until confirm/rollback, so
    // it has to be released here too — otherwise the handles never come back.
    if (source === 'grid') rollbackGridReorder()
    return
  }
  try {
    await reorderFiles(documentId, orderedIds)
    toast.add({ severity: 'success', summary: t('ui.file_view.reorder_saved'), life: 2000 })
    // Release the in-flight lock so the drag re-enables promptly (before the refetch
    // settles); the optimistic order already equals the persisted one.
    if (source === 'grid') confirmGridReorder()
    else fileListRef.value?.confirmReorder()
    queryClient.invalidateQueries({ queryKey: ['document', documentId] })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.file_view.reorder_failed'), life: 3000 })
    // Deterministic local rollback independent of the refetch (which may also fail).
    if (source === 'grid') rollbackGridReorder()
    else fileListRef.value?.rollbackReorder()
    queryClient.invalidateQueries({ queryKey: ['document', documentId] })
  }
}

function confirmDelete(file: { id: string; name: string | null }) {
  confirmDanger({
    message: t('ui.remove_file_confirm', { name: displayName(file.name, t) }),
    header: t('ui.remove_file'),
    accept: async () => {
      try {
        await deleteFile(file.id)
        queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] })
        // Removing the served file changes (or clears) the list row's thumbnail too (#343).
        queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
        toast.add({ severity: 'success', summary: t('ui.file_removed'), life: 2000 })
      } catch {
        toast.add({ severity: 'error', summary: t('ui.failed_remove_file'), life: 3000 })
      }
    },
  })
}

// Invalidate BOTH the document detail (this view's file_id_cover + served file_id) AND the documents
// list (gallery/table/slide-over rows render the served file_id thumbnail), because setting or
// clearing the cover changes which file the thumbnail resolves to.
async function invalidateAfterCoverChange() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] }),
    queryClient.invalidateQueries({ queryKey: queryKeys.documents() }),
  ])
}

async function setCoverFor(file: { id: string }) {
  const documentId = doc.value?.id
  if (!documentId) return
  try {
    await setDocumentCover(documentId, file.id)
    await invalidateAfterCoverChange()
    toast.add({ severity: 'success', summary: t('ui.cover_set'), life: 2000 })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.failed_set_cover'), life: 3000 })
  }
}

async function clearCoverFor() {
  const documentId = doc.value?.id
  if (!documentId) return
  try {
    await clearDocumentCover(documentId)
    await invalidateAfterCoverChange()
    toast.add({ severity: 'success', summary: t('ui.cover_cleared'), life: 2000 })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.failed_set_cover'), life: 3000 })
  }
}

// "Move to document…": a search-driven picker over documents. The rows carry no writable flag — the
// server is the sole authority, so a target the caller cannot write to comes back as a 403 surfaced
// through the error toast (no client-side pre-filter). Both the source and the destination document's
// cached views change, so both are invalidated alongside the document list.
const moveDialogVisible = ref(false)
const fileToMove = ref<FileActionTarget | null>(null)
const moveSearchResults = ref<DocumentListItem[]>([])
const moveTarget = ref<DocumentListItem | null>(null)
const movingFile = ref(false)

// Generation counter for the picker's searches. A response may only publish when it is the newest
// search OF THE CURRENT PICKER SESSION; any other write is harmful, because the AutoComplete
// re-opens its overlay whenever its suggestions change while a search is pending. So a stale write
// re-shows a dropdown — for the previous query, or for a session the user already dismissed and
// reopened — and an out-of-order write replaces the live query's results with an older query's.
// Opening the picker starts a new generation, and every search (including one whose query was
// cleared) bumps it, so any request still in flight from before is superseded.
let moveSearchSeq = 0

function openMoveDialog(file: FileActionTarget) {
  fileToMove.value = file
  moveTarget.value = null
  moveSearchResults.value = []
  moveSearchSeq++
  moveDialogVisible.value = true
}

async function completeMoveSearch(event: { query: string }) {
  const seq = ++moveSearchSeq
  const isCurrent = () => seq === moveSearchSeq && moveDialogVisible.value
  const query = event.query.trim()
  if (!query || !doc.value) {
    moveSearchResults.value = []
    return
  }
  try {
    const { data } = await listDocuments({ search: query, limit: 10 })
    if (!isCurrent()) return
    // Exclude the current document — moving to the same document is rejected by the backend.
    moveSearchResults.value = data.documents.filter((d) => d.id !== doc.value!.id)
  } catch {
    if (!isCurrent()) return
    moveSearchResults.value = []
  }
}

async function confirmMove() {
  const sourceId = doc.value?.id
  const targetId = moveTarget.value?.id
  const fileId = fileToMove.value?.id
  if (!sourceId || !targetId || !fileId) return
  movingFile.value = true
  try {
    await moveFile(fileId, targetId)
    // Dismiss the modal as soon as the SERVER has confirmed the move — the user's action is
    // complete at that point. Holding a full-screen modal mask open across the cache refresh
    // (as this handler used to) makes dismissal hostage to three extra round trips: a slow or
    // failing refetch leaves the app pointer-blocked after a move that already succeeded.
    // Every sibling mutation here (rename, remove, reorder, relations) already invalidates
    // without gating its UI on the refetch.
    moveDialogVisible.value = false
    toast.add({ severity: 'success', summary: t('ui.file_moved'), life: 2000 })
    queryClient.invalidateQueries({ queryKey: queryKeys.document(sourceId) })
    queryClient.invalidateQueries({ queryKey: queryKeys.document(targetId) })
    queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.failed_move_file'), life: 3000 })
  } finally {
    movingFile.value = false
  }
}

const previewQueue = usePreviewQueue()
const previewObjectUrls = ref<Record<string, string>>({})
const previewCardRefs = ref<Record<string, HTMLElement>>({})
let observer: IntersectionObserver | null = null

function revokeAllObjectUrls() {
  for (const url of Object.values(previewObjectUrls.value)) {
    URL.revokeObjectURL(url)
  }
  previewObjectUrls.value = {}
}

function setPreviewCardRef(fileId: string, el: HTMLElement | null) {
  if (el) {
    previewCardRefs.value[fileId] = el
    observer?.observe(el)
  }
}

function loadPreview(fileId: string, rotation: number | undefined, priority: number) {
  previewQueue
    .enqueue(fileId, 'web', priority, undefined, rotation)
    .then((blob) => {
      if (!blob) return
      // Replace any blob URL already held for this file — the processing-time
      // placeholder the data endpoint served (HTTP 200 for a not-yet-generated
      // raster) when re-enqueued after processing finishes — revoking the stale
      // one first so a re-enqueue never leaks an object URL.
      const prev = previewObjectUrls.value[fileId]
      if (prev) URL.revokeObjectURL(prev)
      previewObjectUrls.value[fileId] = URL.createObjectURL(blob)
    })
}

function setupObserver() {
  observer?.disconnect()
  if (typeof IntersectionObserver === 'undefined') {
    observer = null
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const fileId = (entry.target as HTMLElement).dataset.fileId
        if (!fileId) continue
        if (entry.isIntersecting) {
          previewQueue.reprioritize(fileId, 0)
        }
      }
    },
    { rootMargin: '200px' },
  )
}

function loadAllImagePreviews() {
  previewQueue.cancel()
  revokeAllObjectUrls()
  setupObserver()

  const files = doc.value?.files ?? []
  for (const file of files) {
    if (!file.mimetype.startsWith('image/')) continue
    loadPreview(file.id, effectiveRotation(file), 1)
  }
}

// --- Processing poll -------------------------------------------------------------
// A freshly uploaded (or reprocessed) file has its web/thumb rasters generated
// asynchronously. Until they exist the data endpoint answers with a bundled
// placeholder image at HTTP 200, so the first preview fetch caches the placeholder
// blob and nothing would ever refresh it. While any file is still processing we
// poll /file/list, and when a file flips processing -> done we re-enqueue that
// file's preview so the real raster replaces the cached placeholder. Non-image
// files carry no queued raster preview, so a flip only re-enqueues images.
const processingByFile = new Map<string, boolean>()

const poller = createProcessingPoller(async (isDisposed) => {
  const documentId = doc.value?.id
  if (!documentId) return false

  let items
  try {
    items = await getFileList(documentId)
  } catch {
    // Transient failure — keep polling while local state still says processing.
    return [...processingByFile.values()].some(Boolean)
  }

  // The await above may have resolved after unmount; bail before re-enqueuing.
  if (isDisposed()) return false

  const fileById = new Map((doc.value?.files ?? []).map((f) => [f.id, f]))
  for (const item of items) {
    const wasProcessing = processingByFile.get(item.id) === true
    const nowProcessing = item.processing === true
    processingByFile.set(item.id, nowProcessing)
    if (wasProcessing && !nowProcessing) {
      const file = fileById.get(item.id)
      if (file && isImage(file.mimetype)) {
        // Foreground priority — the user is looking at this document now.
        loadPreview(item.id, effectiveRotation(file), 0)
      }
    }
  }

  return shouldPoll(items)
})

// Seed the per-file processing state from the current document detail (its files
// carry the same live `processing` flag) and start polling if anything is still
// processing. Runs on every file-set change so a new upload re-seeds and re-arms.
function syncProcessing() {
  const files = doc.value?.files ?? []
  processingByFile.clear()
  for (const file of files) {
    processingByFile.set(file.id, (file as { processing?: boolean }).processing === true)
  }
  poller.ensurePolling([...processingByFile.values()].some(Boolean))
}

watch(
  () => doc.value?.id,
  () => {
    nextTick(() => {
      loadAllImagePreviews()
      syncProcessing()
    })
  },
  { immediate: true },
)

// The key is SORTED, so it describes the file SET and each file's rotation — the two things
// that decide which previews have to be (re)fetched — and not their order. Unsorted, a
// reorder (#211) changed the key, and the reload below cancels the queue and revokes every
// object URL: every image in the grid would blank out and refetch after each drag, for an
// order the previews do not depend on.
watch(
  () => doc.value?.files?.map((f) => `${f.id}:${effectiveRotation(f)}`).sort().join(','),
  (next, prev) => {
    if (next !== prev)
      nextTick(() => {
        loadAllImagePreviews()
        syncProcessing()
      })
  },
)

onUnmounted(() => {
  poller.dispose()
  previewQueue.cancel()
  revokeAllObjectUrls()
  observer?.disconnect()
  observer = null
  // An in-flight pointer reconciliation is deliberately NOT retired here: it lives at module
  // scope and is bounded on its own, because leaving the document is exactly when the list
  // still needs its final refresh (#343).
})

</script>

<template>
  <div v-if="doc" class="doc-content-view">
    <!-- Description -->
    <div v-if="doc.description" class="doc-description" v-html="sanitizedDescription" />

    <!-- Custom metadata -->
    <div v-if="metadataFields.length" class="doc-metadata">
      <h3 class="doc-metadata-heading">{{ t('ui.metadata.custom_fields') }}</h3>
      <dl class="metadata-list">
        <template v-for="field in metadataFields" :key="field.id">
          <dt class="metadata-name">{{ field.name }}</dt>
          <dd class="metadata-value">{{ formatMetadataValue(field) }}</dd>
        </template>
      </dl>
    </div>

    <!-- Related documents -->
    <div
      v-if="outgoingRelations.length || incomingRelations.length || doc.writable"
      class="doc-relations"
    >
      <div class="doc-relations-header">
        <h3 class="doc-relations-heading">{{ t('ui.relations.title') }}</h3>
        <!-- One control for BOTH groups: the two lists are two halves of one set of linked
             documents, and offering a sort per direction would be two ways to say one thing. -->
        <Select
          v-if="showRelationSort"
          v-model="relationSortKey"
          :options="relationSortOptions"
          optionLabel="label"
          optionValue="value"
          size="small"
          class="relation-sort-select"
          data-testid="relation-sort"
          :aria-label="t('ui.relations.sort_label')"
        />
      </div>

      <!-- Outgoing: this document links to these (removable). -->
      <div v-if="outgoingRelations.length" class="relation-group">
        <p class="relation-group-label">{{ t('ui.relations.links_to') }}</p>
        <div class="relation-list">
          <div v-for="relation in outgoingRelations" :key="relation.id" class="relation-row">
            <i class="pi pi-arrow-right relation-dir-icon" aria-hidden="true" />
            <router-link
              :to="{ name: 'document-view-content', params: { id: relation.id } }"
              class="relation-link"
            >
              {{ relation.title }}
            </router-link>
            <Button
              v-if="doc.writable"
              icon="pi pi-arrow-right-arrow-left"
              text
              rounded
              size="small"
              :loading="savingRelation"
              @click="handleSwapRelation(relation)"
              v-tooltip="t('ui.relations.swap')"
              :aria-label="t('ui.relations.swap')"
            />
            <Button
              v-if="doc.writable"
              icon="pi pi-times"
              text
              rounded
              size="small"
              severity="danger"
              :loading="savingRelation"
              @click="confirmRemoveRelation(relation)"
              v-tooltip="t('ui.relations.remove')"
              :aria-label="t('ui.relations.remove')"
            />
          </div>
        </div>
      </div>

      <!-- Incoming: other documents link here. The relation is owned by the source document, so it
           still has no remove control — but it CAN be reversed from here (#191), which brings it
           onto this document's outgoing list. -->
      <div v-if="incomingRelations.length" class="relation-group">
        <p class="relation-group-label">{{ t('ui.relations.linked_from') }}</p>
        <div class="relation-list">
          <div v-for="relation in incomingRelations" :key="relation.id" class="relation-row">
            <i class="pi pi-arrow-left relation-dir-icon" aria-hidden="true" />
            <router-link
              :to="{ name: 'document-view-content', params: { id: relation.id } }"
              class="relation-link"
              v-tooltip="t('ui.relations.remove_from_source', { title: relation.title })"
            >
              {{ relation.title }}
            </router-link>
            <Button
              v-if="doc.writable"
              icon="pi pi-arrow-right-arrow-left"
              text
              rounded
              size="small"
              :loading="savingRelation"
              @click="handleSwapRelation(relation)"
              v-tooltip="t('ui.relations.swap')"
              :aria-label="t('ui.relations.swap')"
            />
          </div>
        </div>
      </div>

      <!-- Add an outgoing relation. Writable-only. -->
      <div v-if="doc.writable" class="relation-add">
        <AutoComplete
          v-model="selectedRelationTarget"
          :suggestions="relationSearchResults"
          optionLabel="title"
          forceSelection
          fluid
          size="small"
          class="relation-add-autocomplete"
          :placeholder="t('ui.relations.search_placeholder')"
          @complete="completeRelationSearch"
        >
          <template #option="{ option }">
            <div class="relation-search-result">
              <i class="pi pi-file" aria-hidden="true" />
              <span>{{ option.title }}</span>
            </div>
          </template>
        </AutoComplete>
        <Button
          icon="pi pi-question-circle"
          text
          rounded
          size="small"
          severity="secondary"
          data-testid="relation-search-help"
          :aria-label="t('document.search_help.title')"
          @click="toggleRelationHelp"
        />
        <Button
          :label="t('add')"
          icon="pi pi-plus"
          size="small"
          :disabled="!selectedRelationTarget"
          :loading="savingRelation"
          @click="handleAddRelation"
        />
        <Popover ref="relationHelpPanel" class="relation-add-help">
          <SearchHelpContent />
        </Popover>
      </div>
    </div>

    <!-- File view: one section with a grid⇄list toggle (grid default, per-user). -->
    <div v-if="doc.files?.length" class="file-panel">
      <div class="file-panel-header">
        <h3>{{ t('ui.files_count', { count: doc.files.length }) }}</h3>
        <!-- Grid-only transient sort (#211). The LIST carries its own sort in its column
             headers, so offering a second control for it here would be two ways to set one
             thing; the grid has no headers to click, hence a compact Select. It is a control
             rather than a gesture, so it is the sort affordance that works on a phone, where
             the drag handle is the awkward one. -->
        <Select
          v-if="fileViewMode === 'grid' && doc.files.length > 1"
          v-model="gridSortKey"
          :options="gridSortOptions"
          optionLabel="label"
          optionValue="value"
          size="small"
          class="grid-sort-select"
          data-testid="grid-sort"
          :aria-label="t('ui.file_view.sort_label')"
        />
        <SelectButton
          :model-value="fileViewMode"
          :options="fileViewOptions"
          optionLabel="label"
          optionValue="value"
          dataKey="value"
          :allowEmpty="false"
          :aria-label="t('ui.file_view.toggle_label')"
          class="file-view-toggle"
          @update:model-value="(v: FileViewMode) => { if (v) fileViewMode = v }"
        >
          <template #option="{ option }">
            <i :class="option.icon" aria-hidden="true" />
            <span class="file-view-label">{{ option.label }}</span>
          </template>
        </SelectButton>
      </div>

      <!-- GRID: rich previews. Images keep their persisted-rotation controls and the
           PDF viewer is unchanged (preview DOM untouched); every other type gets an icon
           card with an open link so nothing is hidden in the default view. Each tile also
           carries the shared FileActionMenu, so the per-file action menu (and the
           #file-extra mount point) is present in BOTH views. -->
      <DocumentFileGrid
        v-if="fileViewMode === 'grid'"
        :grid="fileGrid"
        :writable="doc.writable"
        :document-id="doc.id"
        :cover-file-id="doc.file_id_cover"
        :access-counts="fileAccessCounts"
        :preview-object-urls="previewObjectUrls"
        :pdf-viewer="PdfViewer"
        :rotating="rotating"
        :preview-card-ref="setPreviewCardRef"
        @open="openPreview"
        @versions="showVersions"
        @delete="confirmDelete"
        @set-cover="setCoverFor"
        @clear-cover="clearCoverFor"
        @move="openMoveDialog"
        @rotate-left="rotateImageLeft"
        @rotate-right="rotateImageRight"
        @rotate="persistRotation"
      >
        <template #file-extra="s">
          <slot name="file-extra" v-bind="s"><FileExtraActions v-bind="s" /></slot>
        </template>
      </DocumentFileGrid>

      <!-- LIST: enriched DataTable (optional columns, quick filter, inline rename,
           drag-handle reorder). Like the grid it flows with the page — it has no inner
           scroll container and no windowing at any length (#196). The same #file-extra
           mount point is forwarded into each row's action menu. -->
      <FileListTable
        v-else
        ref="fileListRef"
        :files="doc.files"
        :writable="doc.writable"
        :document-id="doc.id"
        :cover-file-id="doc.file_id_cover"
        :access-counts="fileAccessCounts"
        @open="openPreview"
        @rename="renameFileTo"
        @delete="confirmDelete"
        @versions="showVersions"
        @reorder="onReorderFiles"
        @set-cover="setCoverFor"
        @clear-cover="clearCoverFor"
        @move="openMoveDialog"
      >
        <template #file-extra="s">
          <slot name="file-extra" v-bind="s"><FileExtraActions v-bind="s" /></slot>
        </template>
      </FileListTable>
    </div>

    <DocumentFileUpload :upload="documentUpload" :writable="doc.writable" />

    <EmptyState
      v-if="!doc.files?.length"
      icon="pi pi-file"
      :message="t('ui.no_files')"
      :action-label="doc.writable ? t('ui.edit_to_add_files') : undefined"
      @action="$router.push({ name: 'document-edit', params: { id: doc.id } })"
    />

    <FileVersionsDialog
      v-model:visible="versionsDialogVisible"
      :file-id="versionsFileId"
      :file-name="versionsFileName"
      :writable="doc.writable"
    />

    <!-- Safe in-app file preview (#144). -->
    <FilePreviewDialog v-model:visible="previewVisible" :file="previewFile" />

    <!-- Move a file to another document (#175). The picker searches all documents; the server enforces
         WRITE on the destination, so no client-side pre-filter narrows the results. -->
    <Dialog
      v-model:visible="moveDialogVisible"
      modal
      :header="t('ui.move_file')"
      :style="{ width: '30rem' }"
    >
      <AutoComplete
        v-model="moveTarget"
        :suggestions="moveSearchResults"
        optionLabel="title"
        forceSelection
        fluid
        size="small"
        :placeholder="t('ui.move_search_placeholder')"
        @complete="completeMoveSearch"
      >
        <template #option="{ option }">
          <div class="relation-search-result">
            <i class="pi pi-file" aria-hidden="true" />
            <span>{{ option.title }}</span>
          </div>
        </template>
      </AutoComplete>
      <template #footer>
        <Button :label="t('cancel')" text @click="moveDialogVisible = false" />
        <Button
          :label="t('ui.move_confirm')"
          icon="pi pi-arrow-right"
          :disabled="!moveTarget"
          :loading="movingFile"
          @click="confirmMove"
        />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.doc-description {
  margin: 0 0 1.5rem;
  color: var(--p-text-color);
  line-height: 1.6;
}
/* Read-only description prose: sanitized to plain <ol>/<ul>; pin native markers
   and indent so lists show numbers / bullets exactly once, never clipped (#70). */
.doc-description :deep(ol) { list-style: decimal outside; padding-left: 1.5em; }
.doc-description :deep(ul) { list-style: disc outside; padding-left: 1.5em; }

.doc-metadata {
  margin: 0 0 1.5rem;
}
.doc-metadata-heading {
  margin: 0 0 0.625rem;
  font-size: 1rem;
  font-weight: 600;
}
.metadata-list {
  display: grid;
  grid-template-columns: minmax(120px, max-content) 1fr;
  gap: 0.375rem 1rem;
  margin: 0;
}
.metadata-name {
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--p-text-muted-color);
}
.metadata-value {
  font-size: 0.875rem;
  color: var(--p-text-color);
  margin: 0;
  word-break: break-word;
}

.doc-relations {
  margin: 0 0 1.5rem;
}
/* Mirrors .file-panel-header: heading left, compact control right, wrapping onto its own line
   on a narrow viewport rather than squeezing the title. With no control rendered the row is the
   heading alone, so its 0.625rem bottom margin is kept HERE and the flex row adds nothing. */
.doc-relations-header {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
}
.doc-relations-heading {
  margin: 0 auto 0.625rem 0;
  font-size: 1rem;
  font-weight: 600;
}
.relation-sort-select {
  margin-bottom: 0.625rem;
  max-width: 13rem;
}
.relation-group {
  margin-bottom: 0.75rem;
}
.relation-group-label {
  margin: 0 0 0.375rem;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--p-text-muted-color);
  text-transform: uppercase;
  letter-spacing: 0.02em;
}
.relation-list {
  border: 1px solid var(--p-content-border-color);
  border-radius: 8px;
  overflow: hidden;
}
.relation-row {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 0.5rem 0.75rem;
  border-bottom: 1px solid var(--p-content-border-color);
}
.relation-row:last-child {
  border-bottom: none;
}
.relation-dir-icon {
  color: var(--p-text-muted-color);
  font-size: 0.8rem;
  flex-shrink: 0;
}
.relation-link {
  flex: 1;
  min-width: 0;
  font-size: 0.875rem;
  color: var(--p-text-color);
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.relation-link:hover {
  color: var(--teedy-brand);
  text-decoration: underline;
}
.relation-add {
  display: flex;
  gap: 0.5rem;
  align-items: flex-start;
  margin-top: 0.5rem;
}
.relation-add-autocomplete {
  flex: 1;
  /* Without this the flex item's automatic minimum size is the input's own intrinsic width, which
     would push the Add button out of a narrow column instead of letting the field shrink. */
  min-width: 0;
}
.relation-search-result {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  font-size: 0.875rem;
}

.file-panel {
  margin-top: 1rem;
}
/* The header carries the heading plus TWO controls in grid mode (the transient sort and the
   grid⇄list toggle, #211). `space-between` alone would strand the sort in the middle of the
   row, so the heading claims the slack instead and the controls stay a pair on the right —
   and they wrap onto their own line rather than squeezing on a phone. */
.file-panel-header {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.75rem;
  flex-wrap: wrap;
}
.file-panel-header h3 {
  margin: 0 auto 0 0;
  font-size: 1rem;
  font-weight: 600;
}
.grid-sort-select {
  max-width: 13rem;
}
.file-view-label {
  margin-left: 0.35rem;
}
</style>
