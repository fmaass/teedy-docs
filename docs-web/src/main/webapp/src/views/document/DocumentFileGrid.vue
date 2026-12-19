<script setup lang="ts">
import type { Component } from 'vue'
import { useI18n } from 'vue-i18n'
import Button from 'primevue/button'
import InputText from 'primevue/inputtext'
import { getFileUrl } from '../../api/file'
import AccessCountBadge from '../../components/AccessCountBadge.vue'
import FileActionMenu, { type FileActionTarget } from '../../components/FileActionMenu.vue'
import type { PreviewFile } from '../../components/FilePreviewDialog.vue'
import { displayName } from '../../utils/fileName'
import type { FileGrid } from './useFileGrid'

// The grid view of a document's files. It renders and reports; the mutations and everything that
// has to survive a switch to the list belong to the view, which also feeds FileListTable.
type RotatableFile = { id: string; rotation?: number }

const props = defineProps<{
  // The view's controller for order, drag and rename. One object for the life of the view.
  grid: FileGrid
  writable: boolean
  documentId: string
  coverFileId?: string | null
  accessCounts: Record<string, number>
  previewObjectUrls: Record<string, string>
  // Owned by the view: once loaded, the viewer has to show at once after a switch back from the list.
  pdfViewer: Component
  rotating: Record<string, boolean>
  // Hands each image card to the view, which loads the previews nearest to the viewport first.
  previewCardRef: (fileId: string, el: HTMLElement | null) => void
}>()

const emit = defineEmits<{
  open: [file: PreviewFile]
  versions: [file: FileActionTarget]
  delete: [file: FileActionTarget]
  setCover: [file: FileActionTarget]
  clearCover: [file: FileActionTarget]
  move: [file: FileActionTarget]
  rotateLeft: [file: RotatableFile]
  rotateRight: [file: RotatableFile]
  rotate: [file: RotatableFile, degrees: number]
}>()

const { t } = useI18n()

const {
  gridRenamingId,
  gridRenameValue,
  startGridRename,
  cancelGridRename,
  commitGridRename,
  gridDragOverId,
  gridDisplayFiles,
  gridReorderEnabled,
  onGridCardMouseDown,
  onGridCardDisarm,
  onGridDragStart,
  onGridDragOver,
  onGridDragLeave,
  onGridDrop,
  onGridDragEnd,
  onGridClickCapture,
} = props.grid

function isImage(mime: string) {
  return mime.startsWith('image/')
}

function fileIcon(mime: string) {
  if (mime.startsWith('image/')) return 'pi pi-image'
  if (mime === 'application/pdf') return 'pi pi-file-pdf'
  return 'pi pi-file'
}
</script>

<template>
  <!-- Tiles render `gridDisplayFiles` — the local optimistic order (#211), projected
       through the transient sort when one is active — not the document's files directly, so a drag
       reorders immediately and a rejected persist can be rolled back. With no sort the
       projection IS the manual array, which is what keeps `index` below a position in the
       order the drop persists. The click listener is on the CONTAINER and in the CAPTURE phase
       because it has to swallow the post-drop click before the tile control under the
       pointer (preview, rotation, action menu) ever sees it. -->
  <div
    class="file-preview-grid"
    @click.capture="onGridClickCapture"
  >
    <template v-for="(file, index) in gridDisplayFiles" :key="file.id">
      <div
        v-if="isImage(file.mimetype)"
        class="file-preview-card"
        :class="{ 'file-card-drag-over': gridDragOverId === file.id }"
        :data-file-id="file.id"
        :ref="(el: any) => previewCardRef(file.id, el as HTMLElement | null)"
        @mousedown="onGridCardMouseDown"
        @mouseup="onGridCardDisarm"
        @mouseleave="onGridCardDisarm"
        @dragstart="onGridDragStart(index, $event)"
        @dragover="onGridDragOver(file.id, $event)"
        @dragleave="onGridDragLeave(file.id)"
        @drop.prevent="onGridDrop(index)"
        @dragend="onGridDragEnd"
      >
        <!-- The image and its rotation controls share ONE fixed-height media band (#283) so the
             filename + action row below sit at the SAME offset as the PDF and generic cards.
             Before, the controls added their own row on top of the stage, dropping an image
             card's title/buttons below a neighbouring PDF or icon card's. -->
        <div class="image-preview-media">
          <!-- The stage IS the open control (#235), exactly as the generic card's icon stage
               is: a real <button> routing to the same `openPreview`, so the picture a user
               clicks behaves like the icon they can already click — and the keyboard reaches
               it too. It wraps ONLY the stage, never the rotation controls below, so those
               stay ordinary buttons rather than nested-in-a-button.
               `draggable="false"` is load-bearing, not defensive: an <img> is a native drag
               source, so a press that travelled even a few pixels started an image drag and
               the browser delivered NO click at all — the same swallow the gallery card was
               fixed for in 126ea8e8. -->
          <button
            type="button"
            class="image-preview-stage media-open"
            :aria-label="t('ui.file_view.open_file', { name: displayName(file.name, t) })"
            @click="emit('open', file)"
          >
            <img
              v-if="previewObjectUrls[file.id]"
              :src="previewObjectUrls[file.id]"
              :alt="displayName(file.name, t)"
              class="rotatable-image"
              draggable="false"
            />
            <i v-else class="pi pi-spin pi-spinner preview-loading-spinner" aria-hidden="true" />
          </button>
          <div v-if="writable" class="image-preview-controls">
            <Button
              icon="pi pi-replay"
              text
              rounded
              size="small"
              severity="secondary"
              :disabled="rotating[file.id]"
              @click="emit('rotateLeft', file)"
              :aria-label="t('ui.rotate_left')"
            />
            <Button
              icon="pi pi-refresh"
              text
              rounded
              size="small"
              severity="secondary"
              :disabled="rotating[file.id]"
              @click="emit('rotateRight', file)"
              :aria-label="t('ui.rotate_right')"
            />
          </div>
        </div>
        <!-- The label holds the file NAME AND NOTHING ELSE. Its textContent is the name:
             nullname.spec and file-panel.spec read this element with toHaveText, so anything
             rendered inside it becomes part of the name as far as they (and a screen reader
             announcing the label) are concerned. The native `title` stays here too: #207 pins
             the hover-to-read-the-full-name affordance to this element. -->
        <div class="file-preview-label" :title="displayName(file.name, t)">{{ displayName(file.name, t) }}</div>
        <!-- #300: the CALLER's own access count, a SIBLING of the label rather than a child.
             It renders only for a file with at least one recorded access, and it sits below
             the label so the label's offset from the card top - the #283 alignment contract
             file-panel.spec measures - is untouched. -->
        <AccessCountBadge
          class="file-preview-access"
          :count="accessCounts[file.id]"
          kind="file"
        />
        <div class="file-card-actions">
          <!-- The ONLY drag origin on a tile (#211): a mousedown here is what arms the CARD
               as a drag source (onGridCardMouseDown), so everything else on the card stays
               an ordinary control. Withdrawn while this tile is being renamed so the editor
               keeps the row to itself. -->
          <span
            v-if="gridReorderEnabled && gridRenamingId !== file.id"
            class="file-card-drag-handle"
            :title="t('ui.file_view.reorder_handle')"
          >
            <i class="pi pi-bars" aria-hidden="true" />
          </span>
          <InputText
            v-if="gridRenamingId === file.id"
            v-model="gridRenameValue"
            class="grid-rename-input"
            size="small"
            autofocus
            @keyup.enter="commitGridRename(file.id)"
            @keyup.escape="cancelGridRename"
            @blur="commitGridRename(file.id)"
          />
          <FileActionMenu
            v-else
            :file="file"
            :writable="writable"
            :document-id="documentId"
            :is-cover="coverFileId === file.id"
            @versions="emit('versions', $event)"
            @preview="emit('open', $event)"
            @rename="startGridRename"
            @delete="emit('delete', $event)"
            @set-cover="emit('setCover', $event)"
            @clear-cover="emit('clearCover', $event)"
            @move="emit('move', $event)"
          >
            <template #extra="s">
              <slot name="file-extra" v-bind="s" />
            </template>
          </FileActionMenu>
        </div>
      </div>
      <div
        v-else-if="file.mimetype === 'application/pdf'"
        class="file-preview-card"
        :class="{ 'file-card-drag-over': gridDragOverId === file.id }"
        @mousedown="onGridCardMouseDown"
        @mouseup="onGridCardDisarm"
        @mouseleave="onGridCardDisarm"
        @dragstart="onGridDragStart(index, $event)"
        @dragover="onGridDragOver(file.id, $event)"
        @dragleave="onGridDragLeave(file.id)"
        @drop.prevent="onGridDrop(index)"
        @dragend="onGridDragEnd"
      >
        <!-- `downloadable=false`: the tile's own action menu now carries the explicit
             Download (#178), so the viewer's built-in one would be a second, unlabelled
             control on the same card — the duplicate #181 removed from the dialog.
             The viewer is boxed to the shared media height (#283) so the filename + action
             row aligns with the image and generic cards; the page scrolls inside the box and
             the page-nav stays pinned at its foot (styles below). -->
        <div class="pdf-preview-media">
          <!-- `openable` (#235): the PAGE AREA opens the preview, the image stage and the
               generic icon stage do. It is a viewer prop rather than a click handler on this
               wrapper because the page area and the nav bar are siblings INSIDE the viewer —
               binding it there is what makes "page-nav and rotation are never hijacked" a
               structural fact instead of a target test this file would have to keep right. -->
          <component
            :is="pdfViewer"
            :src="getFileUrl(file.id)"
            :initial-rotation="file.rotation ?? 0"
            :persistable="writable"
            :downloadable="false"
            openable
            :open-label="t('ui.file_view.open_file', { name: displayName(file.name, t) })"
            @rotate="(deg: number) => emit('rotate', file, deg)"
            @open="emit('open', file)"
          />
        </div>
        <!-- The label holds the file NAME AND NOTHING ELSE. Its textContent is the name:
             nullname.spec and file-panel.spec read this element with toHaveText, so anything
             rendered inside it becomes part of the name as far as they (and a screen reader
             announcing the label) are concerned. The native `title` stays here too: #207 pins
             the hover-to-read-the-full-name affordance to this element. -->
        <div class="file-preview-label" :title="displayName(file.name, t)">{{ displayName(file.name, t) }}</div>
        <!-- #300: the CALLER's own access count, a SIBLING of the label rather than a child.
             It renders only for a file with at least one recorded access, and it sits below
             the label so the label's offset from the card top - the #283 alignment contract
             file-panel.spec measures - is untouched. -->
        <AccessCountBadge
          class="file-preview-access"
          :count="accessCounts[file.id]"
          kind="file"
        />
        <div class="file-card-actions">
          <span
            v-if="gridReorderEnabled && gridRenamingId !== file.id"
            class="file-card-drag-handle"
            :title="t('ui.file_view.reorder_handle')"
          >
            <i class="pi pi-bars" aria-hidden="true" />
          </span>
          <InputText
            v-if="gridRenamingId === file.id"
            v-model="gridRenameValue"
            class="grid-rename-input"
            size="small"
            autofocus
            @keyup.enter="commitGridRename(file.id)"
            @keyup.escape="cancelGridRename"
            @blur="commitGridRename(file.id)"
          />
          <FileActionMenu
            v-else
            :file="file"
            :writable="writable"
            :document-id="documentId"
            :is-cover="coverFileId === file.id"
            @versions="emit('versions', $event)"
            @preview="emit('open', $event)"
            @rename="startGridRename"
            @delete="emit('delete', $event)"
            @set-cover="emit('setCover', $event)"
            @clear-cover="emit('clearCover', $event)"
            @move="emit('move', $event)"
          >
            <template #extra="s">
              <slot name="file-extra" v-bind="s" />
            </template>
          </FileActionMenu>
        </div>
      </div>
      <div
        v-else
        class="file-preview-card file-preview-generic"
        :class="{ 'file-card-drag-over': gridDragOverId === file.id }"
        @mousedown="onGridCardMouseDown"
        @mouseup="onGridCardDisarm"
        @mouseleave="onGridCardDisarm"
        @dragstart="onGridDragStart(index, $event)"
        @dragover="onGridDragOver(file.id, $event)"
        @dragleave="onGridDragLeave(file.id)"
        @drop.prevent="onGridDrop(index)"
        @dragend="onGridDragEnd"
      >
        <!-- The icon stage AND the filename label are one keyboard-focusable button
             that opens the in-app preview — NOT a link to the original file URL, which
             the backend serves as a download (#144). The action buttons below are
             separate, non-navigating targets. -->
        <button
          type="button"
          class="generic-open"
          :aria-label="t('ui.file_view.open_file', { name: displayName(file.name, t) })"
          @click="emit('open', file)"
        >
          <div class="generic-preview-stage">
            <i :class="fileIcon(file.mimetype)" aria-hidden="true" />
          </div>
          <!-- The label holds the file NAME AND NOTHING ELSE. Its textContent is the name:
             nullname.spec and file-panel.spec read this element with toHaveText, so anything
             rendered inside it becomes part of the name as far as they (and a screen reader
             announcing the label) are concerned. The native `title` stays here too: #207 pins
             the hover-to-read-the-full-name affordance to this element. -->
        <div class="file-preview-label" :title="displayName(file.name, t)">{{ displayName(file.name, t) }}</div>
        <!-- #300: the CALLER's own access count, a SIBLING of the label rather than a child.
             It renders only for a file with at least one recorded access, and it sits below
             the label so the label's offset from the card top - the #283 alignment contract
             file-panel.spec measures - is untouched. -->
        <AccessCountBadge
          class="file-preview-access"
          :count="accessCounts[file.id]"
          kind="file"
        />
        </button>
        <div class="file-card-actions">
          <span
            v-if="gridReorderEnabled && gridRenamingId !== file.id"
            class="file-card-drag-handle"
            :title="t('ui.file_view.reorder_handle')"
          >
            <i class="pi pi-bars" aria-hidden="true" />
          </span>
          <InputText
            v-if="gridRenamingId === file.id"
            v-model="gridRenameValue"
            class="grid-rename-input"
            size="small"
            autofocus
            @keyup.enter="commitGridRename(file.id)"
            @keyup.escape="cancelGridRename"
            @blur="commitGridRename(file.id)"
          />
          <FileActionMenu
            v-else
            :file="file"
            :writable="writable"
            :document-id="documentId"
            :is-cover="coverFileId === file.id"
            @versions="emit('versions', $event)"
            @preview="emit('open', $event)"
            @rename="startGridRename"
            @delete="emit('delete', $event)"
            @set-cover="emit('setCover', $event)"
            @clear-cover="emit('clearCover', $event)"
            @move="emit('move', $event)"
          >
            <template #extra="s">
              <slot name="file-extra" v-bind="s" />
            </template>
          </FileActionMenu>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.file-preview-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: var(--teedy-space-lg);
  margin-bottom: var(--teedy-space-xl);
  /* One media height shared by EVERY card type's preview (image band, PDF box, generic icon
     stage), so the filename + action row lands at the same offset on every card and adjacent
     cards line up regardless of file type (#283). */
  --file-card-media-height: 400px;
}

.file-preview-card {
  overflow: hidden;
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--teedy-radius);
  background: var(--p-content-background);
}
/* Every card type opens now (#235), so the primary-border hover the GENERIC card has carried
   since #144 belongs to all three: a card that opens has to read as one, and a grid of mixed
   file types must not answer the pointer in two different colours depending on the type. */
.file-preview-card:hover {
  border-color: var(--p-primary-color);
}
/* The image card's media band: the stage AND the rotation controls together fill one
   shared-height box (#283). The controls therefore no longer stack ON TOP of the stage and push
   the filename down — they sit inside the band, so an image card's title + actions align with the
   PDF and generic cards beside it. */
.image-preview-media {
  height: var(--file-card-media-height);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
/* Rotation stage: fills the band and centers the image. The image itself is physically rotated
   server-side (the served _web raster), so the stage only needs to fit-contain it — no CSS
   transform, no sideways sizing. */
.image-preview-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--p-content-hover-background);
  /* The stage is a <button> since #235. Every declaration below strips UA button chrome that
     would otherwise reach the media band's geometry and break the shared card height (#283). */
  width: 100%;
  min-width: 0;
  padding: 0;
  border: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.rotatable-image {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}

.image-preview-controls {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--teedy-space-xs);
  padding: var(--teedy-space-xs);
  border-top: 1px solid var(--p-content-border-color);
  background: var(--p-content-background);
}

.file-preview-label {
  padding: var(--teedy-file-card-text-y) var(--teedy-file-card-text-x);
  font-size: var(--teedy-font-size-xs);
  color: var(--p-text-muted-color);
  border-top: 1px solid var(--p-content-border-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* #300 — its own line under the name, present only when the file has been accessed. No border of
   its own: it reads as a continuation of the label rather than a third band on the card. */
.file-preview-access {
  padding: 0 var(--teedy-file-card-text-x) var(--teedy-file-card-text-y);
}

/* Generic (non-image, non-PDF) grid card: a large type icon + the file name. The stage
   is an open link; the action menu (with rename/delete/versions) sits below. */
.file-preview-generic {
  display: flex;
  flex-direction: column;
}
.generic-open {
  display: block;
  width: 100%;
  text-align: inherit;
  text-decoration: none;
  color: inherit;
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  font: inherit;
}
.generic-preview-stage {
  height: var(--file-card-media-height);
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--p-content-hover-background);
  color: var(--p-text-muted-color);
  font-size: var(--teedy-file-card-icon-size);
}

/* The grid PDF preview is boxed to the SAME shared media height (#283) so its filename + action
   row aligns with the image and generic cards. The viewer becomes a column INSIDE the box: the
   page column scrolls within the media area while the page-nav bar stays pinned at its foot. This
   :deep is scoped to the grid card's viewer only — the fullscreen preview is a SEPARATE PdfViewer
   instance (FilePreviewDialog, continuous mode) and is untouched. */
.pdf-preview-media {
  height: var(--file-card-media-height);
  display: flex;
  overflow: hidden;
}
.pdf-preview-media :deep(.pdf-viewer) {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.pdf-preview-media :deep(.pdf-canvas-container) {
  flex: 1;
  min-height: 0;
  overflow: auto;
  /* Top-align the width-fitted page so a page taller than the box scrolls from its top edge
     (centering a taller-than-container flex item hides its top behind an unreachable scroll). */
  align-items: flex-start;
}

/* Per-tile action row: hosts the shared FileActionMenu (or the grid inline-rename
   editor). Sits under the label so it never overlaps the preview/rotation controls. */
.file-card-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--teedy-space-xs);
  padding: var(--teedy-file-card-actions-y) var(--teedy-file-card-actions-x);
  border-top: 1px solid var(--p-content-border-color);
  min-height: 2.25rem;
}
/* The cluster WRAPS inside the card, at every viewport (#192).
   A grid tile is `minmax(280px, 1fr)` inside a 960px-capped page, so a tile is ~336px wide
   on a 360px phone and no wider on a large screen — while the worst-case writable PDF
   cluster is TEN 36px controls. They cannot share one line, and because this is a flex row
   the consequence is not an overflow some other rule would catch: the buttons SHRINK.
   Measured against a deliberately unwrapped build at 360px: 30px per control instead of 36,
   so every control in the grid becomes 17% smaller than the identical control in the list,
   and the squeeze deepens with each control added until it clips outright.
   Wrapping has to be set on `.file-action-menu` itself, not on this row: the menu is ONE
   inline-flex child here, so a `flex-wrap` on the row alone would never break the icons.
   The card has no fixed height, so it simply grows by a line.
   e2e/file-list-geometry.spec.ts measures the painted control WIDTH at 360px and 393px. */
.file-card-actions :deep(.file-action-menu) {
  flex-wrap: wrap;
  justify-content: flex-end;
  row-gap: var(--teedy-file-card-actions-y);
  min-width: 0;
}
/* Drag handle (#211). It sits at the LEFT end of the action row (`margin-right: auto`
   against the row's flex-end justification) so the action cluster keeps the right end it has
   always had, and it is a plain span rather than a button: it is a pointer-only affordance
   (native HTML5 drag), exactly like the list's PrimeVue reorder handle, and a focusable
   control that no key can operate would be worse than none. It is deliberately NOT counted
   by e2e/file-list-geometry.spec.ts, which measures the `button, a` controls of the cluster. */
.file-card-drag-handle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  align-self: stretch;
  margin-right: auto;
  padding: 0 var(--teedy-space-xs);
  min-width: 1.5rem;
  color: var(--p-text-muted-color);
  cursor: grab;
}
.file-card-drag-handle:active {
  cursor: grabbing;
}
/* The drop target under the pointer. Inset outline rather than a border: the card clips its
   overflow and has a fixed-height preview stage, so a border would shift the whole tile. */
.file-card-drag-over {
  outline: 2px dashed var(--p-primary-color);
  outline-offset: -2px;
}

.grid-rename-input {
  width: 100%;
  font-size: var(--teedy-font-size-sm);
}

.preview-loading-spinner {
  font-size: var(--teedy-file-card-spinner-size);
  color: var(--p-text-muted-color);
}
</style>
