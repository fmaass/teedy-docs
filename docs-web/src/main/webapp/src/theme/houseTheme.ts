import { onUnmounted } from 'vue'
import { definePreset, Theme } from '@primeuix/themes'
import { usePrimeVue } from 'primevue/config'
import { pageShell } from '../shellPreference'
import { readDeviceSetting } from '../utils/deviceStorage'
import { buildTheme } from './primary'
import { getStoredTheme, loadPreset, type ThemePreset } from './presets'

const HOUSE_FAMILY = 'Aura'

// Aura makes its small buttons and fields lower than its small toggles, so they would not line up in a
// toolbar, and its small icon buttons narrower than the screens inside the shell were laid out for.
const HOUSE_SIZES = {
  semantic: { formField: { sm: { paddingY: '0.5rem' } } },
  components: { button: { root: { sm: { iconOnlyWidth: '2.25rem' } } } },
}

let prepared: { house: ThemePreset; usual: ThemePreset } | null = null

const isFamilyChosen = () => !!readDeviceSetting('teedy-theme')

/**
 * Loads the theme family of the new shell while the app starts, so that the shell can put it on before
 * its first frame. Nothing is loaded when it will not be used: in the old shell, or for a user who has
 * chosen a family.
 */
export async function prepareHouseTheme(): Promise<void> {
  if (pageShell() !== 'new' || isFamilyChosen()) return
  try {
    const [house, usual] = await Promise.all([loadPreset(HOUSE_FAMILY), loadPreset(getStoredTheme())])
    prepared = { house: definePreset(house, HOUSE_SIZES) as ThemePreset, usual }
  } catch (e) {
    console.warn('Failed to load the theme of the new interface; keeping the usual one', e)
  }
}

/**
 * Called by the new shell: its family applies to everything inside it and ends with it, because the
 * public pages keep theirs. Built anew both times, since the brand colour may have arrived meanwhile.
 */
export function useHouseTheme(): void {
  if (!prepared || isFamilyChosen()) return
  const { house, usual } = prepared
  const { config } = usePrimeVue()
  const theme = buildTheme(house)
  config.theme = theme
  // PrimeVue passes the new theme on only after this render. What is rendered now for the first time would
  // still take the sizes and colours of the usual family, and keep them while everything else changes.
  Theme.update({ theme })
  onUnmounted(() => {
    if (!isFamilyChosen()) config.theme = buildTheme(usual)
  })
}

/** The family on screen, for the control that shows and changes it. */
export function familyInForce(): string {
  return prepared && !isFamilyChosen() ? HOUSE_FAMILY : getStoredTheme()
}
