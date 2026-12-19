import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import Button from 'primevue/button'
import PrimeVue, { usePrimeVue } from 'primevue/config'

const loadPreset = vi.hoisted(() => vi.fn())
vi.mock('./presets', async (original) => ({
  ...(await original<object>()),
  loadPreset,
}))

// jsdom's CSS parser does not know `@layer` and prints PrimeVue's whole stylesheet for each one.
const reportError = console.error
vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
  if (!String(args[0]).includes('Could not parse CSS stylesheet')) reportError(...args)
})

type Config = { theme: { preset: { family: string; semantic: { primary: Record<string, string> } }; options: object } }

/** Boots as main.ts does, then shows a screen with or without the new shell. */
async function boot() {
  vi.resetModules()
  const module = await import('./houseTheme')
  const primary = await import('./primary')
  const { useThemeSwitch } = await import('../composables/useThemeSwitch')
  await module.prepareHouseTheme()
  const base = (await loadPreset('Lara')) as never
  let config!: Config
  let switchTheme!: (name: string) => Promise<void>
  const show = (newShell: boolean) =>
    mount(
      {
        setup() {
          config = usePrimeVue().config as unknown as Config
          switchTheme = useThemeSwitch().switchTheme
          if (newShell) module.useHouseTheme()
          return () => null
        },
      },
      { global: { plugins: [[PrimeVue, { theme: primary.buildTheme(base) }]] } },
    )
  return {
    ...primary,
    show,
    familyInForce: module.familyInForce,
    family: () => config.theme.preset.family,
    theme: () => config.theme,
    switchTheme: (name: string) => switchTheme(name),
  }
}

/** Mounts real buttons, first outside the shell if asked to, and reads the styles PrimeVue put in the page. */
async function bootWithButtons(signInFirst: boolean) {
  const { loadPreset: load } = await vi.importActual<typeof import('./presets')>('./presets')
  loadPreset.mockImplementation(load)
  localStorage.setItem('teedy-shell', 'new')
  vi.resetModules()
  const { prepareHouseTheme, useHouseTheme } = await import('./houseTheme')
  const { buildTheme } = await import('./primary')
  await prepareHouseTheme()
  const Shell = defineComponent({
    setup() {
      useHouseTheme()
      return () => h(Button, { size: 'small' })
    },
  })
  const app = mount(
    defineComponent({
      props: { inShell: Boolean },
      setup: (props) => () => (props.inShell ? h(Shell) : h(Button)),
    }),
    { props: { inShell: !signInFirst }, global: { plugins: [[PrimeVue, { theme: buildTheme(await load('Lara')) }]] } },
  )
  await nextTick()
  const show = async (inShell: boolean) => {
    await app.setProps({ inShell })
    await nextTick()
  }
  if (signInFirst) await show(true)
  const size = (styles: string, token: string) => {
    const css = document.querySelector(`style[data-primevue-style-id="${styles}-variables"]`)?.textContent ?? ''
    return new RegExp(`${token}:\\s*([^;]+)`).exec(css)?.[1]
  }
  return { show, size, unmount: () => app.unmount() }
}

beforeEach(() => {
  localStorage.clear()
  loadPreset.mockReset().mockImplementation(async (name: string) => ({ family: name, semantic: { primary: {} } }))
})

describe('the theme of the new shell', () => {
  it('is Aura while the shell is on screen, and the usual one afterwards', async () => {
    localStorage.setItem('teedy-shell', 'new')
    const app = await boot()
    const shell = app.show(true)
    expect(app.family()).toBe('Aura')
    expect(app.familyInForce()).toBe('Aura')
    shell.unmount()
    expect(app.family()).toBe('Lara')
    expect(localStorage.getItem('teedy-theme'), 'nobody chose it').toBeNull()
  })

  it('keeps the configured brand colour, on the way in and on the way out', async () => {
    localStorage.setItem('teedy-shell', 'new')
    const app = await boot()
    const brand = app.derivePrimaryScale('#ff5722')!
    app.setBrandPrimary(brand)
    const shell = app.show(true)
    expect(app.theme().preset.semantic.primary).toMatchObject(brand)
    expect(app.theme().options).toEqual(app.buildTheme({} as never).options)
    shell.unmount()
    expect(app.theme().preset.semantic.primary).toMatchObject(brand)
  })

  it.each([
    ['opened directly', false],
    ['reached through the login screen', true],
  ])('reaches the controls that appear together with the shell, %s', async (_, signInFirst) => {
    const app = await bootWithButtons(signInFirst)
    expect(app.size('semantic', '--p-form-field-padding-y'), 'Aura for the fields').toBe('0.5rem')
    expect(app.size('button', '--p-button-icon-only-width'), 'Aura for the buttons too').toBe('2.5rem')
    await app.show(false)
    expect(app.size('semantic', '--p-form-field-padding-y')).toBe('0.625rem')
    expect(app.size('button', '--p-button-icon-only-width')).toBe('2.75rem')
    app.unmount()
  })

  it('keeps small controls level with the small toggles, and small icon buttons at their width', async () => {
    const app = await bootWithButtons(false)
    expect(app.size('semantic', '--p-form-field-sm-padding-y')).toBe('0.5rem')
    expect(app.size('button', '--p-button-sm-icon-only-width')).toBe('2.25rem')
    app.unmount()
  })

  it('gives way to a family the user chose, before or meanwhile', async () => {
    localStorage.setItem('teedy-shell', 'new')
    localStorage.setItem('teedy-theme', 'Lara')
    const chosen = await boot()
    const first = chosen.show(true)
    expect(chosen.family()).toBe('Lara')
    expect(chosen.familyInForce()).toBe('Lara')
    first.unmount()

    localStorage.removeItem('teedy-theme')
    const app = await boot()
    const shell = app.show(true)
    await app.switchTheme('Nora')
    expect(app.familyInForce()).toBe('Nora')
    shell.unmount()
    expect(app.family()).toBe('Nora')
  })

  it('is not even loaded for the old shell', async () => {
    const app = await boot()
    expect(loadPreset.mock.calls).toEqual([['Lara']])
    app.show(false)
    expect(app.family()).toBe('Lara')
    expect(app.familyInForce()).toBe('Lara')
  })

  it('that cannot be loaded leaves the usual one', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem('teedy-shell', 'new')
    loadPreset.mockRejectedValueOnce(new Error('offline'))
    const app = await boot()
    app.show(true)
    expect(app.family()).toBe('Lara')
    expect(app.familyInForce()).toBe('Lara')
  })
})
