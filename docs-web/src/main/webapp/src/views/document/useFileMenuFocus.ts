import { nextTick, watch, type Ref } from 'vue'
import type { DocumentDetail } from '../../api/document'

/**
 * Where the keyboard focus goes when the button that held it is no longer there.
 *
 * The menu on a file returns the focus to its button. A removed, moved or replaced file takes that
 * button away, often only when the document has been reloaded and the dialog is long closed. The view
 * calls this, because it outlives the file, its card and its row.
 *
 * The order of the files is read from the page: the grid and the list each sort, and the list filters.
 */
export function useFileMenuFocus(
  doc: Ref<DocumentDetail | undefined>,
  root: Ref<HTMLElement | null>,
  dialogs: Ref<boolean>[],
) {
  // The file whose menu was used last, or its successor. Null when there is none left.
  let current: string | null | undefined

  const buttons = () => Array.from(root.value?.querySelectorAll<HTMLElement>('[data-file-menu]') ?? [])
  const shownFiles = () => buttons().map((button) => button.dataset.fileMenu!)
  const nothingFocused = () => !document.activeElement || document.activeElement === document.body

  function onFocusIn(event: FocusEvent) {
    current = (event.target as HTMLElement).dataset.fileMenu ?? current
  }

  function focusCurrent() {
    const button = buttons().find((candidate) => candidate.dataset.fileMenu === current)
    // The view toggle stays while there are files, the upload button while there are none.
    const stable = '.file-view-toggle button[aria-pressed="true"], .p-fileupload-choose-button'
    ;(button ?? root.value?.querySelector<HTMLElement>(stable))?.focus()
  }

  async function focusFile(fileId: string) {
    current = fileId
    await nextTick()
    focusCurrent()
  }

  watch(doc, async (next, previous) => {
    if (!next || next.id !== previous?.id) {
      current = undefined
      return
    }
    const before = shownFiles()
    const index = current ? before.indexOf(current) : -1
    if (index < 0) return
    const focusedBefore = document.activeElement
    const hadFocus = !nothingFocused()
    const version = previous.files?.find(({ id }) => id === current)?.version ?? 0

    await nextTick()
    const after = shownFiles()
    if (after.includes(current!)) {
      // Under a sort, a new name moves the file. A button that is moved loses the focus.
      if (buttons().some((button) => button === focusedBefore) && nothingFocused()) focusCurrent()
      return
    }
    // A new version is a new file to the server. Only a replacement starts above version 0.
    const replacement = next.files?.find((file) => !before.includes(file.id) && (file.version ?? 0) > version)
    const candidates = [replacement?.id, ...before.slice(index + 1), ...before.slice(0, index).reverse()]
    current = candidates.find((id) => id && after.includes(id)) ?? null
    if (hadFocus && nothingFocused()) focusCurrent()
  })

  // A dialog returns the focus to the button it was opened from, unless that has been replaced
  // meanwhile. The focus is then still in the dialog, which is fading out.
  watch(
    () => dialogs.some((open) => open.value),
    async (open) => {
      if (open || current === undefined) return
      await nextTick()
      if (nothingFocused() || document.activeElement!.closest('.p-dialog')) focusCurrent()
    },
  )

  return { onFocusIn, focusFile }
}
