<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import Button from 'primevue/button'
import Menu from 'primevue/menu'
import { useToast } from 'primevue/usetoast'
import { buildFileLink, getFileUrl } from '../api/file'
import { useConsumeKeyPress } from '../utils/consumeKeyPress'
import { displayName } from '../utils/fileName'
import { provideFileMenuEntries, type FileMenuEntry } from './fileMenuEntries'

// The actions on one file, shared by the file list and the grid: Preview and Download at once, and
// everything else in one menu. Version history and Copy link are READ actions and always offered. The
// others change the document, so they, and whatever the caller adds through `extra` (#73 "Edit pages",
// #117 "Upload new version"), are there only when it is writable. This is the single place the
// read-only gate for per-file mutations lives, so every consumer inherits it.
//
// The content of `extra` sits beside the menu and stays mounted while the menu closes. It adds entries
// with useFileMenuEntries; anything it renders is shown next to the buttons.
//
// Preview is emitted rather than handled here: each consumer already owns the in-app preview dialog
// (#144), and routing through the parent keeps ONE preview path per view. Download, by contrast, is a
// plain anchor at the ORIGINAL file URL — the backend serves that URL as an attachment under a
// locked-down CSP, so it can only ever download, never render. That is why it is labelled Download and
// never "open".
//
// Copy link (#192) IS handled here, because it has no per-consumer behaviour to route: it writes a deep
// link to this exact file to the clipboard and reports the outcome. Handing a colleague the precise
// file is a read action, and the link grants nothing (the recipient still needs their own READ on the
// document).
export interface FileActionTarget {
  id: string
  // Nullable to match the file panel's model — a file can be served without a name.
  name: string | null
  mimetype: string
}

const props = defineProps<{
  file: FileActionTarget
  writable: boolean
  // The document this file belongs to. Required: the copy-link action is always offered, so
  // there is no state in which the menu can render without knowing where the file lives.
  // The file rows themselves carry no document id, so every consumer must thread it down.
  documentId: string
  // True when this file is the document's explicit cover: the "set as cover" action is hidden and a
  // "remove as cover" action is offered instead. Defaults to false so consumers that do not manage a
  // cover keep their current behaviour.
  isCover?: boolean
}>()

const emit = defineEmits<{
  versions: [file: FileActionTarget]
  preview: [file: FileActionTarget]
  rename: [file: FileActionTarget]
  delete: [file: FileActionTarget]
  setCover: [file: FileActionTarget]
  clearCover: [file: FileActionTarget]
  move: [file: FileActionTarget]
}>()

const { t } = useI18n()
const toast = useToast()

// Routed through displayName so a null-named file gets the localized fallback instead of
// an accessible name reading "Open " — file.name is nullable on the wire.
const shownName = computed(() => displayName(props.file.name, t))
const previewLabel = computed(() => t('ui.file_view.open_file', { name: shownName.value }))
const menuLabel = computed(() => t('ui.file_view.more_actions', { name: shownName.value }))

// Same try/catch+toast shape as DocumentViewPermissions' share-link copy. The try covers
// the PROPERTY ACCESS as well as the write: on a plain-http origin (not a secure context)
// `navigator.clipboard` is undefined and reading `.writeText` off it throws synchronously,
// which must land in the same error toast rather than escaping as an unhandled rejection.
async function copyLink() {
  try {
    await navigator.clipboard.writeText(buildFileLink(props.documentId, props.file.id))
    toast.add({ severity: 'success', summary: t('ui.file_view.link_copied'), life: 2000 })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.file_view.link_copy_failed'), life: 3000 })
  }
}

const extraEntries = provideFileMenuEntries()

const entries = computed<(FileMenuEntry & { danger?: boolean })[]>(() => {
  const read = [
    { label: t('ui.versions.title'), icon: 'pi pi-history', run: () => emit('versions', props.file) },
    { label: t('ui.file_view.copy_link'), icon: 'pi pi-link', run: copyLink },
  ]
  if (!props.writable) return read
  return [
    ...read,
    ...extraEntries.value,
    props.isCover
      ? { label: t('ui.remove_as_cover'), icon: 'pi pi-image', run: () => emit('clearCover', props.file) }
      : { label: t('ui.set_as_cover'), icon: 'pi pi-image', run: () => emit('setCover', props.file) },
    { label: t('ui.move_file'), icon: 'pi pi-arrow-right', run: () => emit('move', props.file) },
    { label: t('rename'), icon: 'pi pi-pencil', run: () => emit('rename', props.file) },
    { label: t('ui.remove_file'), icon: 'pi pi-trash', run: () => emit('delete', props.file), danger: true },
  ]
})
const busy = computed(() => entries.value.some((entry) => entry.busy))

const DANGER = Object.fromEntries(
  ['color', 'focus-color', 'icon-color', 'icon-focus-color'].map((part) => [
    `--p-menu-item-${part}`,
    'var(--teedy-danger-text)',
  ]),
)

const items = computed(() =>
  entries.value.map(({ label, icon, run, busy, danger }) => ({
    label,
    icon: busy ? 'pi pi-spin pi-spinner' : icon,
    disabled: busy,
    style: danger ? DANGER : undefined,
    command: () => {
      // First, so that a dialog opened by the action returns the focus to the button.
      focusButton()
      run()
    },
  })),
)

const menuId = useId()
const consumeKeyPress = useConsumeKeyPress()
const menu = ref<InstanceType<typeof Menu> | null>(null)
const button = ref<{ $el: HTMLElement } | null>(null)
const open = ref(false)

function focusButton() {
  button.value?.$el.focus({ preventScroll: true })
}

function onButtonKeydown(event: KeyboardEvent) {
  // The browser opens the menu with a click. Held down, the key would go on to act inside it.
  if (event.key === 'Enter' && !event.repeat) consumeKeyPress(event)
  if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
  event.preventDefault()
  consumeKeyPress(event)
  menu.value?.show(event)
}

async function onMenuKeydown(event: KeyboardEvent) {
  if (event.code === 'Enter' || event.code === 'NumpadEnter' || event.code === 'Space') consumeKeyPress(event)
  // The menu is at the end of the page. From the button, Tab goes on to what follows it.
  else if (event.code === 'Tab') focusButton()
  else {
    await nextTick()
    document.getElementById(menuId)?.querySelector('[data-p-focused="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }
}

// Scrolling or resizing the page closes the menu as well, and would leave the focus nowhere.
function onHide() {
  open.value = false
  if (document.getElementById(menuId)?.contains(document.activeElement)) focusButton()
}
</script>

<template>
  <div class="file-action-menu">
    <Button
      icon="pi pi-eye"
      text
      rounded
      size="small"
      severity="secondary"
      @click="emit('preview', file)"
      v-tooltip="previewLabel"
      :aria-label="previewLabel"
    />
    <Button
      as="a"
      icon="pi pi-download"
      text
      rounded
      size="small"
      severity="secondary"
      class="file-action-download"
      :href="getFileUrl(file.id)"
      :download="file.name ?? ''"
      v-tooltip="t('download')"
      :aria-label="t('download')"
    />
    <slot v-if="writable" name="extra" :file="file" :writable="writable" />
    <Button
      ref="button"
      :icon="busy ? 'pi pi-spin pi-spinner' : 'pi pi-ellipsis-v'"
      text
      rounded
      size="small"
      severity="secondary"
      :data-file-menu="file.id"
      :aria-label="menuLabel"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-controls="menuId"
      :aria-busy="busy || undefined"
      @click="menu?.toggle($event)"
      @dblclick.stop
      @keydown="onButtonKeydown"
    />
    <Menu
      :id="menuId"
      ref="menu"
      class="file-action-menu-popup"
      popup
      :model="items"
      :aria-label="menuLabel"
      :pt="{ list: { onKeydown: onMenuKeydown } }"
      @show="open = true"
      @hide="onHide"
    />
  </div>
</template>

<style scoped>
.file-action-menu {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
}
</style>

<style>
/* Not scoped: the menu is moved to the end of the page. On a phone held sideways it is taller than the
   screen. */
.file-action-menu-popup {
  max-height: 100dvh;
  overflow-y: auto;
}

/* The entries are links without an address. The general link style would hide the colour of Remove. */
.file-action-menu-popup a {
  color: inherit;
  text-decoration: none;
}
</style>
