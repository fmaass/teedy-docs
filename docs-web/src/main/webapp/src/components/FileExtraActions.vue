<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useVersionUpload } from '../composables/useVersionUpload'
import { useFileMenuEntries } from './fileMenuEntries'
import PdfPageOrganizer from './PdfPageOrganizer.vue'

// Single-source mount point for per-file EXTRA actions, shared by the grid tiles and the list rows. It
// is rendered in FileActionMenu's writable-only `#extra` slot in BOTH views, so any action added here
// appears in both and inherits the writable gate, with no edits to FileListTable or the grid markup.
//
// >>> Extra per-file actions live HERE (and only here): <<<
//   #73  "Edit pages"         — PDF page operations (guard on file.mimetype === 'application/pdf')
//   #117 "Upload new version" — replace-with-new-version upload
// Each adds an entry to the menu. What the entry opens is rendered below, beside the menu, because the
// menu is removed as soon as an entry is chosen.
const props = defineProps<{
  file: { id: string; name: string | null; mimetype: string }
  writable: boolean
}>()

// --- #117.1 "Upload new version" ---------------------------------------------------
// A self-contained per-file action: pick a replacement file and post it through the
// shared version pipeline (previousFileId = THIS file's id) so it becomes v(n+1) of the
// same chain rather than a second attachment. useVersionUpload owns the network wiring
// (also used by the versions dialog).
const { t } = useI18n()
const { input: versionInput, uploading: uploadingVersion, pick: pickNewVersion, onPicked } =
  useVersionUpload()

function onVersionPicked(event: Event) {
  return onPicked(event, props.file.id)
}

const isPdf = computed(() => props.file.mimetype === 'application/pdf')
const organizerOpen = ref(false)

useFileMenuEntries(() => [
  ...(isPdf.value
    ? [{ label: t('ui.pdf_organizer.edit_pages'), icon: 'pi pi-file-edit', run: () => (organizerOpen.value = true) }]
    : []),
  { label: t('ui.versions.upload_new'), icon: 'pi pi-upload', run: pickNewVersion, busy: uploadingVersion.value },
])
</script>

<template>
  <PdfPageOrganizer v-if="isPdf" v-model:open="organizerOpen" :file-id="file.id" :file-name="file.name" />
  <input
    ref="versionInput"
    type="file"
    class="upload-version-input"
    hidden
    @change="onVersionPicked"
  />
</template>
