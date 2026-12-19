import { describe, it, expect, vi } from 'vitest'

// The real boot module runs against the real PrimeVue plugin. Only the parts of the app that have
// nothing to do with theming are replaced: the routed views, and the family token sets.
const shell = vi.hoisted(() => ({
  switchTheme: undefined as undefined | ((name: string) => Promise<void>),
  config: undefined as undefined | { theme: { preset: { family: string }; options: Record<string, unknown> } },
}))
vi.mock('./App.vue', async () => {
  const { usePrimeVue } = await import('primevue/config')
  const { useThemeSwitch } = await import('./composables/useThemeSwitch')
  return {
    default: {
      setup() {
        shell.config = usePrimeVue().config as unknown as typeof shell.config
        shell.switchTheme = useThemeSwitch().switchTheme
        return () => null
      },
    },
  }
})
vi.mock('./router', () => ({ default: { install: () => {}, isReady: async () => {} } }))
vi.mock('./theme/presets', () => ({
  loadPreset: vi.fn(async (name: string) => ({ family: name, semantic: { primary: { 500: '#000000' } } })),
  themeNames: ['Aura', 'Lara', 'Material', 'Nora'],
  getStoredTheme: () => 'Lara',
}))

// jsdom's CSS parser does not know `@layer` and prints PrimeVue's whole stylesheet for each one.
const reportError = console.error
vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
  if (!String(args[0]).includes('Could not parse CSS stylesheet')) reportError(...args)
})

describe('theme at boot and after a switch', () => {
  it('runs on the same options, so a switched theme looks like the same theme after a reload', async () => {
    document.body.innerHTML = '<div id="app"></div>'
    await import('./main')
    await vi.waitFor(() => expect(shell.config).toBeDefined())

    const config = shell.config!
    const bootOptions = JSON.parse(JSON.stringify(config.theme.options))
    expect(config.theme.preset.family).toBe('Lara')
    expect(bootOptions).toEqual({
      darkModeSelector: '.dark-mode',
      cssLayer: { name: 'primevue', order: 'primevue' },
    })

    await shell.switchTheme!('Aura')
    expect(config.theme.preset.family).toBe('Aura')
    expect(config.theme.options).toEqual(bootOptions)
  })
})
