import { computed, inject, onScopeDispose, provide, shallowReactive, type InjectionKey } from 'vue'

export interface FileMenuEntry {
  label: string
  icon: string
  run: () => void
  /** The action is running. Its entry cannot be chosen again until it has finished. */
  busy?: boolean
}

type Entries = () => FileMenuEntry[]

const FileMenuKey: InjectionKey<Set<Entries>> = Symbol('file-menu')

/** For FileActionMenu: the entries added by the components in its `extra` slot, in their order. */
export function provideFileMenuEntries() {
  const sources = shallowReactive(new Set<Entries>())
  provide(FileMenuKey, sources)
  return computed(() => [...sources].flatMap((entries) => entries()))
}

/**
 * Adds entries to the menu of the file this component belongs to.
 *
 * The component itself sits beside the menu, not in it. The menu is removed as soon as an action is
 * chosen, and a dialog, a file input or a running upload has to outlive that.
 */
export function useFileMenuEntries(entries: Entries) {
  const sources = inject(FileMenuKey, null)
  if (!sources) return
  sources.add(entries)
  onScopeDispose(() => sources.delete(entries))
}
