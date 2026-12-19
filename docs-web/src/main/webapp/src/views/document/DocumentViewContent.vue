<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { displayName } from '../../utils/fileName'
import { readDeviceSetting, writeDeviceSetting } from '../../utils/deviceStorage'
import EmptyState from '../../components/EmptyState.vue'
import FileVersionsDialog from '../../components/FileVersionsDialog.vue'
import SelectButton from 'primevue/selectbutton'
import Select from 'primevue/select'
import FileListTable from '../../components/FileListTable.vue'
import FileExtraActions from '../../components/FileExtraActions.vue'
import FilePreviewDialog from '../../components/FilePreviewDialog.vue'
import { useAuthStore } from '../../stores/auth'
import { injectDocument } from './documentKey'
import { injectAccessCounts } from './accessCountsKey'
import { fileAccessCountMap } from '../../composables/useAccessCounts'
import { useDocumentRelations } from './useDocumentRelations'
import { useDocumentUpload } from './useDocumentUpload'
import { useFileActions } from './useFileActions'
import { useFileGrid } from './useFileGrid'
import { useFileMenuFocus } from './useFileMenuFocus'
import { provideKeyPressOwner } from '../../utils/consumeKeyPress'
import { useFileMove } from './useFileMove'
import { useFilePreview } from './useFilePreview'
import { useFileRotation } from './useFileRotation'
import { useImagePreviews } from './useImagePreviews'
import DocumentDetails from './DocumentDetails.vue'
import DocumentFileGrid from './DocumentFileGrid.vue'
import DocumentFileUpload from './DocumentFileUpload.vue'
import DocumentMoveDialog from './DocumentMoveDialog.vue'
import DocumentRelations from './DocumentRelations.vue'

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
const authStore = useAuthStore()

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
  readDeviceSetting(`${FILE_VIEW_MODE_KEY}:${authStore.username}`) === 'list' ? 'list' : 'grid',
)
watch(fileViewMode, (v) => writeDeviceSetting(fileViewStorageKey(), v))
const fileViewOptions = computed(() => [
  { label: t('ui.file_view.grid'), value: 'grid' as FileViewMode, icon: 'pi pi-th-large' },
  { label: t('ui.file_view.list'), value: 'list' as FileViewMode, icon: 'pi pi-list' },
])

const documentRelations = useDocumentRelations(doc)

const versionsDialogVisible = ref(false)
const versionsFileId = ref<string | null>(null)
const versionsFileName = ref('')

function showVersions(file: { id: string; name: string | null }) {
  versionsFileId.value = file.id
  versionsFileName.value = displayName(file.name, t)
  versionsDialogVisible.value = true
}

const documentUpload = useDocumentUpload(doc)
const { rotating, effectiveRotation, persistRotation, rotateImageLeft, rotateImageRight } = useFileRotation(doc)
const { previewVisible, previewFile, openPreview } = useFilePreview(doc)

// Reference to the list so a failed reorder can be rolled back deterministically at the
// component that owns the optimistic order (present only while the list view is mounted).
const fileListRef = ref<InstanceType<typeof FileListTable> | null>(null)

const { renameFileTo, onReorderFiles, confirmDelete, setCoverFor, clearCoverFor } = useFileActions(doc, {
  // Looked up when a save is answered: by then the grid exists, and the list may be gone.
  grid: { confirm: () => fileGrid.confirmGridReorder(), rollback: () => fileGrid.rollbackGridReorder() },
  list: {
    confirm: () => fileListRef.value?.confirmReorder(),
    rollback: () => fileListRef.value?.rollbackReorder(),
  },
})
const fileGrid = useFileGrid(doc, renameFileTo, (ids) => onReorderFiles(ids, 'grid'))
const { gridSortKey, gridSortOptions } = fileGrid

const fileMove = useFileMove(doc)
const { openMoveDialog } = fileMove

const { previewObjectUrls, setPreviewCardRef } = useImagePreviews(doc, effectiveRotation)

const rootRef = ref<HTMLElement | null>(null)
provideKeyPressOwner()
const { onFocusIn, focusFile } = useFileMenuFocus(doc, rootRef, [versionsDialogVisible, fileMove.moveDialogVisible])
</script>

<template>
  <div v-if="doc" ref="rootRef" class="doc-content-view" @focusin="onFocusIn">
    <DocumentDetails :doc="doc" />

    <DocumentRelations :relations="documentRelations" :writable="doc.writable" />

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
        @rename-closed="focusFile"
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
        @rename-closed="focusFile"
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

    <DocumentMoveDialog :move="fileMove" />
  </div>
</template>

<style scoped>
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
