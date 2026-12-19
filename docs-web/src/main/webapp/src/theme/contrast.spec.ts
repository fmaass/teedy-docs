import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { contrastOf, readableTextOn, relativeLuminance } from '../utils/contrast'
import { buildPreset, derivePrimaryScale, resetBrandPrimaryForTest, setBrandPrimary } from './primary'
import { loadPreset } from './presets'

// The colours of the new shell in its own theme family and with the stock brand colour, calculated from
// the preset and the token file the app ships. An operator's colours and stylesheet are theirs.

const MINIMUM = 4.5
type Mode = 'light' | 'dark'
type Colour = [r: number, g: number, b: number, a: number]
type Tree = { [key: string]: string | Tree }

const css = readFileSync('src/assets/teedy-tokens.css', 'utf8')

/** What the component's own style sets for `selector`; it wins over the colour of the theme family. */
function declaredIn(component: string, selector: string, property: string): string | undefined {
  const style = readFileSync(component, 'utf8').split('<style scoped>')[1]
  const rule = style.split(`\n${selector} {`)[1]?.split('}')[0]
  return rule?.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`))?.[1]
}

/** The custom properties a rule sets; `selector` starts a line. */
function tokensOf(selector: string): Record<string, string> {
  const block = css.slice(css.indexOf(`\n${selector} {`) + 1 || css.indexOf(`${selector} {`)).split('\n}')[0]
  return Object.fromEntries(Array.from(block.matchAll(/(--[\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value]))
}

const kebab = (key: string) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
/** `semantic.text.mutedColor` as the dotted path a preset refers to it by: `text.muted.color`. */
function flatten(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree ?? {}).reduce<Record<string, string>>((all, [key, value]) => {
    if (key === 'colorScheme') return all
    const path = prefix + kebab(key).replaceAll('-', '.')
    return Object.assign(all, typeof value === 'object' ? flatten(value, `${path}.`) : { [path]: value })
  }, {})
}

async function palette(mode: Mode) {
  const preset = buildPreset(await loadPreset('Aura')) as unknown as {
    primitive: Tree
    semantic: Tree
    components: Tree
  }
  const scheme = (preset.semantic.colorScheme as Tree)[mode] as Tree
  const preseted = { ...flatten(preset.primitive), ...flatten(preset.semantic), ...flatten(scheme) }
  for (const name of ['button', 'inputtext', 'menu']) {
    const component = preset.components[name] as Tree
    const own = (component.colorScheme as Tree | undefined)?.[mode] as Tree
    Object.assign(preseted, flatten(component, `${name}.`), flatten(own, `${name}.`))
  }
  const tokens = { ...tokensOf(':root'), ...(mode === 'dark' ? tokensOf('.dark-mode') : {}) }

  function resolve(value: string): Colour {
    if (value === 'transparent') return [0, 0, 0, 0]
    const mix = /^color-mix\(in srgb, (\S+)(?: (\d+)%)?, transparent(?: (\d+)%)?\)$/.exec(value)
    if (mix) {
      const [r, g, b, a] = resolve(mix[1])
      return [r, g, b, (a * (mix[2] ? Number(mix[2]) : 100 - Number(mix[3]))) / 100]
    }
    const reference = /^\{([\w.]+)\}$/.exec(value)?.[1] ?? /^var\(--p-([\w-]+)\)$/.exec(value)?.[1].replaceAll('-', '.')
    if (reference) {
      if (!(reference in preseted)) throw new Error(`The preset has no ${reference}`)
      return resolve(preseted[reference])
    }
    const token = value.startsWith('--') ? value : /^var\((--teedy-[\w-]+)\)$/.exec(value)?.[1]
    if (token) return resolve(tokens[token])
    if (relativeLuminance(value) === null) throw new Error(`Not a colour this test can read: ${value}`)
    return [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)).concat(1) as Colour
  }
  return { resolve }
}

const hex = (colour: Colour) => `#${colour.slice(0, 3).map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`
const over = ([r, g, b, a]: Colour, below: Colour): Colour => [
  r * a + below[0] * (1 - a),
  g * a + below[1] * (1 - a),
  b * a + below[2] * (1 - a),
  1,
]

beforeEach(resetBrandPrimaryForTest)

const SURFACE = '{content.background}'
const STATUS = ['success', 'warning', 'danger', 'info', 'neutral'].map(
  (name): [string, string, string] => [name, `--teedy-${name}-text`, `--teedy-${name}-bg`],
)
const PAIRS: [string, string, string][] = [
  ['text', '{text.color}', SURFACE],
  ['muted text', '{text.muted.color}', SURFACE],
  ['a hovered entry', '{text.color}', '{content.hover.background}'],
  ['a focused menu entry', '{navigation.item.focus.color}', '{navigation.item.focus.background}'],
  ['the heading of a menu group', '{navigation.submenu.label.color}', SURFACE],
  ['a plain link', '{primary.color}', SURFACE],
  ['brand text', '--teedy-brand', SURFACE],
  ['a primary button', '{primary.contrast.color}', '{primary.color}'],
  ['a primary button, hovered', '{primary.contrast.color}', '{primary.hover.color}'],
  ['a primary button, pressed', '{primary.contrast.color}', '{primary.active.color}'],
  ...STATUS,
]

// The entry of the navigation panel that is open, on the tint that is drawn under it.
const NAV_LINK = 'src/views/shell/ShellNavLink.vue'
const ACTIVE_LINK = [
  declaredIn(NAV_LINK, '.panel-link.active', 'color')!,
  declaredIn(NAV_LINK, '.panel-link.active', 'background')!,
] as const

// The top bar without a configured colour, part by part, as its components are really drawn.
const ACCOUNT_BUTTON =
  declaredIn('src/views/shell/ShellAccountMenu.vue', '.account-button', 'color') ?? '{button.text.secondary.color}'
const TOP_BAR_PAIRS: [string, string, string][] = [
  ['the search text', '{inputtext.root.color}', '{inputtext.root.background}'],
  ['the search placeholder', '{inputtext.root.placeholder.color}', '{inputtext.root.background}'],
  ['Add', '{button.root.primary.color}', '{button.root.primary.background}'],
  ['Add, hovered', '{button.root.primary.hover.color}', '{button.root.primary.hover.background}'],
  ['Add, pressed', '{button.root.primary.active.color}', '{button.root.primary.active.background}'],
  ['the account button', ACCOUNT_BUTTON, 'transparent'],
  ['the account button, hovered', ACCOUNT_BUTTON, '{button.text.secondary.hover.background}'],
  ['the account button, pressed', ACCOUNT_BUTTON, '{button.text.secondary.active.background}'],
  ['the name in the account menu', '{menu.root.color}', '{menu.root.background}'],
  ['the heading in the account menu', '{menu.submenu.label.color}', '{menu.submenu.label.background}'],
  ['an account menu entry', '{menu.item.color}', '{menu.root.background}'],
  ['an account menu entry, focused or hovered', '{menu.item.focus.color}', '{menu.item.focus.background}'],
]
// The button of the navigation panel on a phone has an icon only, for which 3:1 is the limit.
const ICON_MINIMUM = 3
const TOP_BAR_ICONS: [string, string, string][] = [
  ['the menu button', '{button.text.primary.color}', 'transparent'],
  ['the menu button, hovered', '{button.text.primary.color}', '{button.text.primary.hover.background}'],
  ['the menu button, pressed', '{button.text.primary.color}', '{button.text.primary.active.background}'],
]

describe.each(['light', 'dark'] as const)('contrast in %s mode', (mode) => {
  async function ratioOf(text: string, background: string) {
    const { resolve } = await palette(mode)
    const behind = over(resolve(background), resolve(SURFACE))
    return contrastOf(relativeLuminance(hex(over(resolve(text), behind)))!, relativeLuminance(hex(behind))!)
  }

  it.each([...PAIRS, ...TOP_BAR_PAIRS])('%s is readable', async (_name, text, background) => {
    const ratio = await ratioOf(text, background)
    expect(ratio, `${text} on ${background}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(MINIMUM)
  })

  // The tint follows a colour the operator chooses, so this has to hold for whatever that is.
  it.each([null, '#ff5722', '#ffeb3b', '#00e5ff', '#000000', '#ffffff'])(
    'the open entry of the panel is readable with the brand colour %s',
    async (brand) => {
      setBrandPrimary(derivePrimaryScale(brand))
      const ratio = await ratioOf(...ACTIVE_LINK)
      expect(ratio, `${ACTIVE_LINK.join(' on ')}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(MINIMUM)
    },
  )

  it.each(TOP_BAR_ICONS)('%s is recognisable', async (_name, icon, background) => {
    const ratio = await ratioOf(icon, background)
    expect(ratio, `${icon} on ${background}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(ICON_MINIMUM)
  })
})

describe('contrast without a mode of its own', () => {
  it.each(['--teedy-warning-fill', '--teedy-warning-fill-hover', '--teedy-warning-fill-active'])(
    'white on %s is readable',
    (token) => {
      expect(contrastOf(relativeLuminance(tokensOf(':root')[token])!, 1)).toBeGreaterThanOrEqual(MINIMUM)
    },
  )

  // Two colours in wide use on which white is not readable, and one from each end of the scale.
  it.each(['#888888', '#2aabd2', '#1e7a97', '#ffff00', '#ff0000', '#0000ff', '#000000', '#ffffff'])(
    'the text of a tag badge on %s is readable',
    (colour) => {
      const ratio = contrastOf(relativeLuminance(colour)!, relativeLuminance(readableTextOn(colour)!)!)
      expect(ratio, ratio.toFixed(2)).toBeGreaterThanOrEqual(MINIMUM)
    },
  )
})
