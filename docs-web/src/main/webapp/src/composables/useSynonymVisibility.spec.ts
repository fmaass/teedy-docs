import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  useSynonymVisibility,
  resetSynonymVisibility,
  SYNONYMS_STORAGE_KEY,
} from './useSynonymVisibility'
import { TAG_ICONS_STORAGE_KEY, resetTagIconsVisibility, tagIconsVisible } from './useTagIcons'

/**
 * The one "Show synonyms" switch both tag trees share (#322). It is a per-device display
 * preference like the tag-icon switch, and it has to be ONE value: the sidebar tree and the tag
 * page tree (and the mobile drawer's copy of the sidebar) all read it at once.
 */
describe('useSynonymVisibility', () => {
  beforeEach(() => {
    localStorage.clear()
    resetSynonymVisibility()
  })

  it('shows synonyms by default', () => {
    expect(useSynonymVisibility().visible.value).toBe(true)
  })

  it('every caller reads the SAME state: a change through one is seen by another', () => {
    const a = useSynonymVisibility()
    const b = useSynonymVisibility()
    a.setVisible(false)
    expect(b.visible.value).toBe(false)
    b.setVisible(true)
    expect(a.visible.value).toBe(true)
  })

  it('remembers a hidden choice across a reload', () => {
    useSynonymVisibility().setVisible(false)
    expect(localStorage.getItem(SYNONYMS_STORAGE_KEY)).toBe('hidden')
    resetSynonymVisibility()
    expect(useSynonymVisibility().visible.value).toBe(false)
    useSynonymVisibility().setVisible(true)
    resetSynonymVisibility()
    expect(useSynonymVisibility().visible.value).toBe(true)
  })

  it('anything but the stored "hidden" means shown', () => {
    localStorage.setItem(SYNONYMS_STORAGE_KEY, 'garbage')
    resetSynonymVisibility()
    expect(useSynonymVisibility().visible.value).toBe(true)
  })

  it('a browser that refuses storage still gets the switch for this page', () => {
    // The test environment's localStorage is not a Storage instance, so spy on the object itself.
    const spy = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    try {
      expect(() => useSynonymVisibility().setVisible(false)).not.toThrow()
      expect(useSynonymVisibility().visible.value).toBe(false)
      expect(spy).toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('the synonym switch is its own preference: the tag-icon switch is untouched', () => {
    useSynonymVisibility().setVisible(false)
    expect(localStorage.length).toBe(1)
    expect(localStorage.key(0)).toBe(SYNONYMS_STORAGE_KEY)
    expect(localStorage.getItem(TAG_ICONS_STORAGE_KEY)).toBeNull()
    resetTagIconsVisibility()
    expect(tagIconsVisible.value).toBe(true)
  })

  it('two trees flipping it one after the other: the last flip wins, in memory and in storage', () => {
    const a = useSynonymVisibility()
    const b = useSynonymVisibility()
    a.setVisible(false)
    b.setVisible(true)
    expect(a.visible.value).toBe(true)
    expect(localStorage.getItem(SYNONYMS_STORAGE_KEY)).toBeNull()
    b.setVisible(false)
    a.setVisible(false)
    expect(b.visible.value).toBe(false)
    expect(localStorage.getItem(SYNONYMS_STORAGE_KEY)).toBe('hidden')
  })
})
