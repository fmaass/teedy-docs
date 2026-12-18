import { readonly, ref } from 'vue'

/**
 * The "Show synonyms" switch of the tag trees (#322).
 *
 * A per-device display preference stored like the tag-icon switch (useTagIcons.ts): a `teedy_*`
 * localStorage key, where only the string `hidden` hides and anything else — including nothing,
 * which is every installation on upgrade — shows.
 */
export const SYNONYMS_STORAGE_KEY = 'teedy_tag_synonyms'

const HIDDEN = 'hidden'

function readStoredVisibility(): boolean {
  try {
    return localStorage.getItem(SYNONYMS_STORAGE_KEY) !== HIDDEN
  } catch {
    return true
  }
}

/**
 * Module-level, so it is ONE switch: the sidebar tree, its copy in the mobile drawer and the tag
 * page tree can all be mounted at once, and a ref per caller initialised from storage would leave
 * each of them showing its own stale copy after the switch is flipped in another.
 */
const visible = ref(readStoredVisibility())

function setVisible(value: boolean): void {
  visible.value = value
  try {
    if (value) {
      localStorage.removeItem(SYNONYMS_STORAGE_KEY)
    } else {
      localStorage.setItem(SYNONYMS_STORAGE_KEY, HIDDEN)
    }
  } catch {
    // The choice still applies to this page; it just will not survive a reload.
  }
}

export function useSynonymVisibility() {
  return { visible: readonly(visible), setVisible }
}

/** Re-reads the stored preference — for tests that seed localStorage after this module loaded. */
export function resetSynonymVisibility(): void {
  visible.value = readStoredVisibility()
}
