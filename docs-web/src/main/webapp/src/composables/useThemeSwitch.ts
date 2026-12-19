import { usePrimeVue } from 'primevue/config'
import { buildTheme } from '../theme/primary'
import { loadPreset, themeNames, getStoredTheme } from '../theme/presets'
import { writeDeviceSetting } from '../utils/deviceStorage'

export { themeNames, getStoredTheme }

export function useThemeSwitch() {
  const PrimeVue = usePrimeVue()

  async function switchTheme(name: string) {
    // Through the SHARED theme builder, never a locally pasted primary scale: a family switch
    // rebuilds the theme from the family's own base, so anything the rebuild does not carry over
    // is lost. Hard-coding the stock scale here is what used to wipe a custom brand colour (#241)
    // the moment a user picked Aura/Lara/Material/Nora.
    const base = await loadPreset(name)
    PrimeVue.config.theme = buildTheme(base)
    writeDeviceSetting('teedy-theme', name)
  }

  return { switchTheme, themeNames }
}
