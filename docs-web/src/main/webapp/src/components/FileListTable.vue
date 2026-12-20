<script setup lang="ts">
import { computed, ref, watch, type VNode } from 'vue'
import { useI18n } from 'vue-i18n'
import DataTable from 'primevue/datatable'
import type { DataTableSortEvent, DataTableRowReorderEvent, DataTableRowDoubleClickEvent } from 'primevue/datatable'
import Column from 'primevue/column'
import InputText from 'primevue/inputtext'
import Button from 'primevue/button'
import Popover from 'primevue/popover'
import Checkbox from 'primevue/checkbox'
import { formatDate, formatFileSize } from '../utils/formatters'
import { displayName } from '../utils/fileName'
import { writeDeviceSetting } from '../utils/deviceStorage'
import FileActionMenu from './FileActionMenu.vue'
import AccessCountBadge from './AccessCountBadge.vue'
import CoverBadge from './CoverBadge.vue'

// Enriched, authenticated file LIST (the grid⇄list toggle's "list" mode). Owns the
// list-only affordances: quick filter, optional columns, transient sort, drag-handle
// reorder and inline rename. The list has NO inner scroll container and no windowing:
// it flows with the page exactly like the grid does, however many files it holds (#196).
// All *mutations* are delegated up (the parent owns the document + query cache); this
// component only owns presentation + local order/filter/sort/rename UI state. Every write
// affordance is gated on `writable` so a read-only viewer sees a browse-only table.
export interface FilePanelFile {
  id: string
  // Nullable: the backend serializes a file name as nullable, so legacy/inbox rows can arrive
  // without one. Every name read here guards against that.
  name: string | null
  mimetype: string
  size: number
  create_date: number
  // Nullable: the backend serializes a file's uploader (creator) as nullable, so a legacy file
  // can arrive without one. The uploader column renders it directly (an absent value shows blank).
  creator: string | null
  version: number
  rotation?: number
}

const props = defineProps<{
  files: FilePanelFile[]
  writable: boolean
  // The document these files belong to. The rows carry no document id of their own, so it is
  // threaded down for FileActionMenu's copy-link deep link (#192).
  documentId: string
  // The document's explicit cover file id (#174), or null when the cover is derived from order. The
  // matching row shows a cover badge and offers "remove as cover"; every other row offers "set as
  // cover".
  coverFileId?: string | null
  // #300 — the CALLING user's own access count per file id, or an empty map while the counts are
  // still loading. Passed in rather than fetched here: the document view owns the single query, so
  // an N-row table still costs zero extra requests.
  accessCounts?: Record<string, number>
}>()

const emit = defineEmits<{
  open: [file: FilePanelFile]
  rename: [fileId: string, name: string]
  // The rename field was closed with the keyboard, saved or not.
  renameClosed: [fileId: string]
  delete: [file: FilePanelFile]
  versions: [file: FilePanelFile]
  reorder: [orderedIds: string[]]
  setCover: [file: FilePanelFile]
  clearCover: [file: FilePanelFile]
  move: [file: FilePanelFile]
}>()

const { t } = useI18n()

// Above this count the drag handle is withdrawn. It is NOT a rendering cap — every row
// always renders — it guards the reorder contract: `POST /file/reorder` needs the COMPLETE
// id order, and a drag over a very long list is both error-prone and easy to drop rows from.
const LARGE_LIST_THRESHOLD = 100

// Optional-column visibility. Icon + Name are always shown; Created + Size default on,
// Uploader default off (accepted decision). Persisted so a user's column choice sticks.
const COLUMNS_KEY = 'teedy_file_columns'
type ColumnKey = 'created' | 'size' | 'uploader'
const DEFAULT_COLUMNS: Record<ColumnKey, boolean> = { created: true, size: true, uploader: false }

function readColumns(): Record<ColumnKey, boolean> {
  try {
    const raw = localStorage.getItem(COLUMNS_KEY)
    if (!raw) return { ...DEFAULT_COLUMNS }
    const parsed = JSON.parse(raw) as Partial<Record<ColumnKey, unknown>>
    // Coerce defensively: a stale/tampered value must never drop the mandatory shape. A preference
    // saved while #300 briefly had an "accesses" column carries an extra key, which is simply ignored.
    return {
      created: typeof parsed.created === 'boolean' ? parsed.created : DEFAULT_COLUMNS.created,
      size: typeof parsed.size === 'boolean' ? parsed.size : DEFAULT_COLUMNS.size,
      uploader: typeof parsed.uploader === 'boolean' ? parsed.uploader : DEFAULT_COLUMNS.uploader,
    }
  } catch {
    return { ...DEFAULT_COLUMNS }
  }
}

const columns = ref<Record<ColumnKey, boolean>>(readColumns())
watch(columns, (v) => writeDeviceSetting(COLUMNS_KEY, JSON.stringify(v)), { deep: true })

const colPopover = ref<InstanceType<typeof Popover> | null>(null)
function toggleColumns(event: Event) {
  colPopover.value?.toggle(event)
}

// Quick filter — client-side name/mimetype contains-match.
const filterText = ref('')

// Transient sort: clicking a header sorts the display for this session only; it is
// never persisted (only an explicit drag persists order). removableSort lets a third
// click clear it, returning to the saved custom order.
const sortField = ref<string | undefined>(undefined)
const sortOrder = ref<number | undefined>(undefined)

function onSort(event: DataTableSortEvent) {
  sortField.value = (event.sortField as string) || undefined
  sortOrder.value = event.sortOrder ?? undefined
  // A transient sort supersedes the custom-order view; drop any stale reorder-failure.
  reorderFailed.value = false
}

// Local working copy of the order. Seeded from (and re-seeded on every refetch of)
// props.files, which the backend returns in the persisted `order`. A drag mutates it
// optimistically and emits the new id order; the parent persists + refetches, which
// re-seeds this to the authoritative order (so a reorder survives reload). A successful
// re-seed also clears any prior reorder-failure state — the list is showing the
// authoritative order again.
const orderedFiles = ref<FilePanelFile[]>([])

// The order in effect BEFORE the last optimistic drag, kept so a failed persist can be
// rolled back locally and deterministically — never left showing an unsaved order under
// the "saved" indicator, even if the parent's refetch also fails.
let orderBeforeDrag: FilePanelFile[] = []
const reorderFailed = ref(false)
// Serialize reorders: only ONE may be in flight. While a persist is pending the drag is
// disabled, so a second drag can never overwrite the single pre-drag snapshot (which
// would let a late failure roll back to the wrong order). Set on drag, cleared when the
// parent confirms/rolls back the persist (or on any re-seed).
const reorderPending = ref(false)

watch(
  () => props.files,
  (f) => {
    orderedFiles.value = [...f]
    reorderFailed.value = false
    reorderPending.value = false
  },
  { immediate: true },
)

const filteredFiles = computed(() => {
  const q = filterText.value.trim().toLowerCase()
  if (!q) return orderedFiles.value
  return orderedFiles.value.filter(
    // A null-name file has no name to match: it survives an empty filter (handled above) but a
    // non-empty query can only match it on mimetype, never on the missing name.
    (f) => (f.name ?? '').toLowerCase().includes(q) || f.mimetype.toLowerCase().includes(q),
  )
})

const largeList = computed(() => filteredFiles.value.length > LARGE_LIST_THRESHOLD)

// Drag reorder is only meaningful over the full, unfiltered, unsorted list — reordering a
// filtered/sorted subset is ambiguous, and the backend needs the complete id order. Also
// inherently write-gated.
const reorderEnabled = computed(
  () =>
    props.writable &&
    !filterText.value &&
    !sortField.value &&
    !largeList.value &&
    !reorderPending.value,
)

function onRowReorder(event: DataTableRowReorderEvent) {
  // One reorder in flight at a time — ignore a second while pending so the single
  // pre-drag snapshot is never overwritten (the handle is also disabled meanwhile).
  if (reorderPending.value) return
  // Snapshot the pre-drag order BEFORE applying the optimistic one, so a persist failure
  // can be reverted to exactly the last saved sequence.
  orderBeforeDrag = [...orderedFiles.value]
  reorderFailed.value = false
  reorderPending.value = true
  const next = event.value as FilePanelFile[]
  orderedFiles.value = next
  emit(
    'reorder',
    next.map((f) => f.id),
  )
}

// Called by the parent when POST /file/reorder resolves. On success the optimistic order
// already equals the persisted one, so we just release the in-flight lock.
function confirmReorder() {
  reorderPending.value = false
}

// Called by the parent when POST /file/reorder rejects: restore the pre-drag order
// locally, flip the indicator to the not-saved state, and release the lock — regardless
// of whether the parent's refetch succeeds.
function rollbackReorder() {
  orderedFiles.value = [...orderBeforeDrag]
  reorderFailed.value = true
  reorderPending.value = false
}

function onRowDblclick(event: DataTableRowDoubleClickEvent) {
  emit('open', event.data as FilePanelFile)
}

function fileIcon(mime: string) {
  if (mime.startsWith('image/')) return 'pi pi-image'
  if (mime === 'application/pdf') return 'pi pi-file-pdf'
  return 'pi pi-file'
}

// --- Inline rename (double-click name cell + F2 + Rename in the action menu) ---
const renamingId = ref<string | null>(null)
const renameValue = ref('')

function startRename(file: FilePanelFile) {
  if (!props.writable) return
  renamingId.value = file.id
  // Seed the editor with an empty string for a null-name file so the user names it from scratch
  // (and the trim() on commit never sees a null).
  renameValue.value = file.name ?? ''
}

function cancelRename() {
  renamingId.value = null
  renameValue.value = ''
}

function commitRename(fileId: string) {
  if (renamingId.value !== fileId) return
  const name = renameValue.value.trim()
  const original = orderedFiles.value.find((f) => f.id === fileId)?.name
  if (!name || name === original) return cancelRename()
  emit('rename', fileId, name)
  cancelRename()
}

function closeRename(fileId: string, save: boolean) {
  if (save) commitRename(fileId)
  else cancelRename()
  emit('renameClosed', fileId)
}

// `autofocus` alone is no help: browsers honour it once per page.
const focusField = ({ el }: VNode) => (el as HTMLElement).focus()

function onNameKeydown(event: KeyboardEvent, file: FilePanelFile) {
  if (event.key === 'F2') {
    event.preventDefault()
    startRename(file)
  }
}

defineExpose({ columns, reorderEnabled, reorderFailed, reorderPending, confirmReorder, rollbackReorder })
</script>

<template>
  <div class="file-list-section">
    <div class="file-list-toolbar">
      <InputText
        v-model="filterText"
        class="file-filter-input"
        size="small"
        :placeholder="t('ui.file_view.filter_placeholder')"
        :aria-label="t('ui.file_view.filter_aria')"
      />

      <span
        v-if="orderedFiles.length > 1"
        class="file-order-indicator"
        :class="{ transient: !!sortField, failed: reorderFailed && !sortField }"
        v-tooltip="sortField ? t('ui.file_view.order_sorted_hint') : reorderFailed ? t('ui.file_view.order_failed_hint') : t('ui.file_view.order_custom_hint')"
      >
        <i
          :class="sortField ? 'pi pi-sort-alt' : reorderFailed ? 'pi pi-exclamation-triangle' : 'pi pi-bars'"
          aria-hidden="true"
        />
        {{ sortField ? t('ui.file_view.order_sorted') : reorderFailed ? t('ui.file_view.order_failed') : t('ui.file_view.order_custom') }}
      </span>

      <!-- The chooser is hidden on narrow viewports, where every metadata column is
           collapsed anyway (see the responsive block below) and it would offer choices
           that cannot take effect. -->
      <Button
        class="file-columns-btn"
        icon="pi pi-sliders-h"
        text
        size="small"
        severity="secondary"
        :label="t('ui.file_view.columns')"
        :aria-label="t('ui.file_view.columns')"
        @click="toggleColumns"
      />
      <Popover ref="colPopover">
        <div class="file-columns-panel">
          <div class="file-column-option">
            <Checkbox v-model="columns.created" binary inputId="file-col-created" />
            <label for="file-col-created">{{ t('ui.file_view.col_created') }}</label>
          </div>
          <div class="file-column-option">
            <Checkbox v-model="columns.size" binary inputId="file-col-size" />
            <label for="file-col-size">{{ t('ui.file_view.col_size') }}</label>
          </div>
          <div class="file-column-option file-column-option-uploader">
            <Checkbox v-model="columns.uploader" binary inputId="file-col-uploader" />
            <label for="file-col-uploader">{{ t('ui.file_view.col_uploader') }}</label>
          </div>
        </div>
      </Popover>
    </div>

    <DataTable
      :value="filteredFiles"
      dataKey="id"
      :sortField="sortField"
      :sortOrder="sortOrder"
      removableSort
      stripedRows
      :rowHover="true"
      :reorderableRows="reorderEnabled"
      class="file-data-table"
      :class="{ 'has-uploader': columns.uploader }"
      @row-reorder="onRowReorder"
      @row-dblclick="onRowDblclick"
      @sort="onSort"
    >
      <Column
        v-if="reorderEnabled"
        rowReorder
        headerClass="file-col-handle"
        bodyClass="file-col-handle"
        :reorderableColumn="false"
      />

      <Column headerClass="file-col-icon" bodyClass="file-col-icon">
        <template #body="{ data }">
          <!-- The icon opens the in-app preview (emits `open`), it does NOT link to the
               original attachment URL — that URL is served as a download, so linking to
               it here would trigger a browser download instead of showing the file (#144). -->
          <button
            type="button"
            class="file-open-link"
            :aria-label="t('ui.file_view.open_file', { name: displayName(data.name, t) })"
            @click="emit('open', data)"
            @dblclick.stop
          >
            <i :class="fileIcon(data.mimetype)" aria-hidden="true" />
          </button>
        </template>
      </Column>

      <Column
        field="name"
        :header="t('ui.file_view.col_name')"
        sortable
        headerClass="file-col-name"
        bodyClass="file-col-name"
      >
        <template #body="{ data }">
          <!-- One flex line: the name shrinks (and ellipsizes) so the cover badge and the
               action cluster keep their room instead of being pushed off-screen (#170). -->
          <div class="file-name-cell">
            <InputText
              v-if="renamingId === data.id"
              v-model="renameValue"
              class="rename-input"
              size="small"
              autofocus
              @vue:mounted="focusField"
              @keyup.enter="closeRename(data.id, true)"
              @keyup.escape="closeRename(data.id, false)"
              @blur="commitRename(data.id)"
            />
            <!-- The cell ellipsizes, so the full name is only recoverable on hover (#207). -->
            <span
              v-else
              class="file-name-text"
              tabindex="0"
              :title="displayName(data.name, t)"
              @dblclick.stop="startRename(data)"
              @keydown="onNameKeydown($event, data)"
            >{{ displayName(data.name, t) }}</span>
            <!-- #300: the CALLING user's own count for this file, folded into the NAME cell
                 rather than given a column of its own. A column added ~5.5rem of fixed width and
                 pushed the table past its container at the #170 breakpoints; the name column is
                 the flexible one, so an inline badge here costs the table no width at all. It is
                 a SIBLING of .file-name-text, never a child: that span's textContent is the file
                 name, which nullname.spec and file-panel.spec read. It is a <span>, so it is not
                 one of the `button, a` controls the #170 cluster contract counts (and it is not
                 in the action cell either). -->
            <AccessCountBadge
              class="file-access-badge"
              :count="accessCounts?.[data.id]"
              kind="file"
            />
            <CoverBadge v-if="coverFileId && data.id === coverFileId" />
          </div>
        </template>
      </Column>

      <Column
        v-if="columns.created"
        field="create_date"
        :header="t('ui.file_view.col_created')"
        sortable
        headerClass="file-col-created"
        bodyClass="file-col-created"
      >
        <template #body="{ data }">
          <span class="file-meta">{{ formatDate(data.create_date) }}</span>
        </template>
      </Column>

      <Column
        v-if="columns.size"
        field="size"
        :header="t('ui.file_view.col_size')"
        sortable
        headerClass="file-col-size"
        bodyClass="file-col-size"
      >
        <template #body="{ data }">
          <span class="file-meta">{{ formatFileSize(data.size) }}</span>
        </template>
      </Column>

      <Column
        v-if="columns.uploader"
        field="creator"
        :header="t('ui.file_view.col_uploader')"
        sortable
        headerClass="file-col-uploader"
        bodyClass="file-col-uploader"
      >
        <template #body="{ data }">
          <span class="file-meta">{{ data.creator }}</span>
        </template>
      </Column>

      <Column headerClass="file-col-actions" bodyClass="file-col-actions">
        <template #body="{ data }">
          <FileActionMenu
            :file="data"
            :writable="writable"
            :document-id="documentId"
            :is-cover="!!coverFileId && data.id === coverFileId"
            @versions="emit('versions', data)"
            @preview="emit('open', data)"
            @rename="startRename(data)"
            @delete="emit('delete', data)"
            @set-cover="emit('setCover', data)"
            @clear-cover="emit('clearCover', data)"
            @move="emit('move', data)"
          >
            <!-- Forward the parent's per-file extra actions into the (writable-gated)
                 action menu, so #73/#117 mount in ONE place and light up here too. -->
            <template #extra="s">
              <slot name="file-extra" v-bind="s" />
            </template>
          </FileActionMenu>
        </template>
      </Column>
    </DataTable>

    <p v-if="filterText && filteredFiles.length === 0" class="file-no-matches">
      {{ t('ui.file_view.no_matches') }}
    </p>
  </div>
</template>

<style scoped>
.file-list-section {
  margin-top: 0.5rem;
}

.file-list-toolbar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
  flex-wrap: wrap;
}

.file-filter-input {
  flex: 1 1 12rem;
  min-width: 0;
  max-width: 20rem;
}

.file-order-indicator {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.1rem 0.5rem;
  font-size: 0.75rem;
  border-radius: 999px;
  background: var(--p-content-hover-background);
  color: var(--p-text-muted-color);
  white-space: nowrap;
}
/* Muted text is too faint on this grey. */
:global(.new-shell .file-order-indicator:not(.transient, .failed)) {
  color: var(--p-text-color);
}
.file-order-indicator.transient {
  background: var(--teedy-warning-bg);
  color: var(--teedy-warning-text);
}
.file-order-indicator.failed {
  background: var(--p-red-100, #fee2e2);
  color: var(--p-red-700, #b91c1c);
}
.file-order-indicator i {
  font-size: 0.7rem;
}

.file-columns-btn {
  margin-left: auto;
}

.file-columns-panel {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  min-width: 10rem;
}
.file-column-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.file-column-option label {
  font-size: 0.875rem;
  cursor: pointer;
}

.file-open-link {
  color: var(--p-text-muted-color);
  display: inline-flex;
  align-items: center;
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  font: inherit;
}
.file-open-link:hover {
  color: var(--teedy-brand);
}

.file-name-cell {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  min-width: 0;
}

.file-name-text {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: default;
  outline-offset: 2px;
}

.rename-input {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 0.875rem;
}

.file-meta {
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}

.file-no-matches {
  margin: 0.5rem 0 0;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}

/* ---------------------------------------------------------------------------
   Row geometry (#170). Every row has the same three 36px controls: Preview, Download and the button
   of the menu that holds the other actions. They take 112px, so they share one line at every width.
   What gives way on a narrow screen is the metadata:

     >= 1024px  Uploader may be enabled (the widest optional column). The page content is capped at
                960px by `.doc-view`, so a wider window is not a roomier row.
     <=  899px  tighter cells and metadata columns
     <=  639px  Created + Size collapse too, and the column chooser goes with them (it would
                otherwise offer choices that cannot take effect)
     <=  479px  the tightest cells

   e2e/file-list-geometry.spec.ts is the standing gate. It measures the controls, the name column and
   the overflow from 360px to 1440px, in the list and on the grid card.
   --------------------------------------------------------------------------- */

/* The name column absorbs the row's slack and ellipsizes. `max-width: 0` stops the
   file name from driving the column's preferred width (an auto-layout table otherwise
   sizes this column to the longest name and pushes the action cluster off-screen —
   that IS #170); `width: 100%` makes it the column that receives the leftover space;
   `min-width` is the 8rem readability floor the redesign guarantees. */
.file-data-table :deep(td.file-col-name) {
  width: 100%;
  max-width: 0;
  min-width: 8rem;
}

.file-data-table :deep(.file-col-handle),
.file-data-table :deep(.file-col-icon) {
  width: 3rem;
}

.file-data-table :deep(.file-col-created),
.file-data-table :deep(.file-col-uploader) {
  width: 10rem;
}

.file-data-table :deep(.file-col-size) {
  width: 7rem;
}

/* #300 — the access badge shares the name cell, so it must never be the thing that grows it:
   it keeps its intrinsic width and the name span (min-width: 0) absorbs the squeeze by
   ellipsizing, exactly as it already does for the cover badge. */
.file-data-table :deep(.file-access-badge) {
  flex: 0 0 auto;
}

/* `min-width` is the floor the auto-layout table may not squeeze past: the name column takes all the
   width it can get, and would take the actions' too. 8rem = three 36px controls, two 2px gaps and the
   halved gutters. */
.file-data-table :deep(td.file-col-actions),
.file-data-table :deep(th.file-col-actions) {
  text-align: right;
  padding-left: 0.5rem;
  padding-right: 0.5rem;
  min-width: 8rem;
}

@media (max-width: 1023px) {
  .file-data-table :deep(.file-col-uploader) {
    display: none;
  }
  .file-column-option-uploader {
    display: none;
  }
}

@media (max-width: 899px) {
  .file-data-table :deep(th),
  .file-data-table :deep(td) {
    padding: 0.5rem 0.375rem;
  }
  .file-data-table :deep(.file-col-handle),
  .file-data-table :deep(.file-col-icon) {
    width: 2.5rem;
  }
  .file-data-table :deep(.file-col-created) {
    width: 7rem;
  }
  .file-data-table :deep(.file-col-size) {
    width: 5rem;
  }
  /* Restated, because the wide band's cell rule outranks the element-level one above on specificity,
     media query or not. */
  .file-data-table :deep(td.file-col-actions),
  .file-data-table :deep(th.file-col-actions) {
    padding-left: 0.375rem;
    padding-right: 0.375rem;
  }
}

@media (max-width: 639px) {
  .file-data-table :deep(.file-col-created),
  .file-data-table :deep(.file-col-size) {
    display: none;
  }
  .file-columns-btn {
    display: none;
  }
}

@media (max-width: 479px) {
  .file-data-table :deep(th),
  .file-data-table :deep(td) {
    padding: 0.5rem 0.125rem;
  }
  .file-data-table :deep(.file-col-handle),
  .file-data-table :deep(.file-col-icon) {
    width: 2rem;
  }
  /* Only 4px of cell padding to pay for here. */
  .file-data-table :deep(td.file-col-actions),
  .file-data-table :deep(th.file-col-actions) {
    min-width: 7.5rem;
    padding-left: 0.125rem;
    padding-right: 0.125rem;
  }
}
</style>
