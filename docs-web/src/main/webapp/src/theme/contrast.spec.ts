import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import { contrastOf, readableTextOn, relativeLuminance } from '../utils/contrast'
import { buildPreset, derivePrimaryScale, resetBrandPrimaryForTest, setBrandPrimary } from './primary'
import { loadPreset, themeNames } from './presets'

// The colours of the new shell with the stock brand colour, calculated from the preset and the
// stylesheets the app ships; in its own theme family unless a test names another. An operator's colours
// and stylesheet are theirs.

const MINIMUM = 4.5
type Mode = 'light' | 'dark'
type Colour = [r: number, g: number, b: number, a: number]
type Tree = { [key: string]: string | Tree }

const css = readFileSync('src/assets/teedy-tokens.css', 'utf8')
const themeCss = readFileSync('src/assets/teedy-theme.css', 'utf8')

/** What the component's own style sets for `selector`; it wins over the colour of the theme family. */
function declaredIn(component: string, selector: string, property: string): string | undefined {
  const style = readFileSync(component, 'utf8').split('<style scoped>')[1]
  const rule = style.split(`\n${selector} {`)[1]?.split('}')[0]
  return rule?.match(new RegExp(`(?:^|[\\s;])${property}:\\s*([^;]+);`))?.[1]
}

/** The custom properties a rule sets; `selector` starts a line. */
function tokensOf(selector: string, source = css): Record<string, string> {
  const start = source.startsWith(`${selector} {`) ? 0 : source.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`No rule for ${selector}`)
  const block = source.slice(start).split('\n}')[0]
  return Object.fromEntries(Array.from(block.matchAll(/(--[\w-]+):\s*([^;]+);/g), ([, name, value]) => [name, value]))
}

/** The text colour a rule of the app-wide stylesheet sets. */
function themeColour(selector: string): string | undefined {
  return themeCss.split(`\n${selector} {`)[1]?.split('}')[0].match(/(?:^|[\s;])color:\s*([^;]+);/)?.[1]
}

const kebab = (key: string) => key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
/** `semantic.text.mutedColor` as the dotted path a preset refers to it by: `text.muted.color`. PrimeVue leaves `root` out. */
function flatten(tree: Tree, prefix = ''): Record<string, string> {
  return Object.entries(tree ?? {}).reduce<Record<string, string>>((all, [key, value]) => {
    if (key === 'colorScheme') return all
    const path = prefix + (key === 'root' ? '' : kebab(key).replaceAll('-', '.'))
    const below = path && !path.endsWith('.') ? `${path}.` : path
    return Object.assign(all, typeof value === 'object' ? flatten(value, below) : { [path]: value })
  }, {})
}

async function palette(mode: Mode, family: string) {
  const preset = buildPreset(await loadPreset(family)) as unknown as {
    primitive: Tree
    semantic: Tree
    components: Tree
  }
  const scheme = (preset.semantic.colorScheme as Tree)[mode] as Tree
  const preseted = { ...flatten(preset.primitive), ...flatten(preset.semantic), ...flatten(scheme) }
  for (const name of ['button', 'datatable', 'inputtext', 'menu', 'message', 'togglebutton']) {
    const component = preset.components[name] as Tree
    const own = (component.colorScheme as Tree | undefined)?.[mode] as Tree
    Object.assign(preseted, flatten(component, `${name}.`), flatten(own, `${name}.`))
  }
  const inShell = {
    ...tokensOf(':where(.new-shell)', themeCss),
    ...tokensOf(mode === 'light' ? ':where(.new-shell:not(.dark-mode))' : ':where(.new-shell.dark-mode)', themeCss),
  }
  for (const [name, value] of Object.entries(inShell)) {
    const path = name.replace(/^--p-/, '').replaceAll('-', '.')
    if (!(path in preseted)) throw new Error(`PrimeVue has no ${name}`)
    preseted[path] = value
  }
  const tokens = { ...tokensOf(':root'), ...(mode === 'dark' ? tokensOf('.dark-mode') : {}) }

  function resolve(value: string): Colour {
    if (value === 'transparent') return [0, 0, 0, 0]
    const mix = /^color-mix\(in srgb, ?(\S+)(?: (\d+)%)?, transparent(?: (\d+)%)?\)$/.exec(value)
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
    const rgba = /^rgba\((\d+), ?(\d+), ?(\d+), ?([\d.]+)\)$/.exec(value)
    if (rgba) return rgba.slice(1).map(Number) as Colour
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
  ['the search text', '{inputtext.color}', '{inputtext.background}'],
  ['the search placeholder', '{inputtext.placeholder.color}', '{inputtext.background}'],
  ['Add', '{button.primary.color}', '{button.primary.background}'],
  ['Add, hovered', '{button.primary.hover.color}', '{button.primary.hover.background}'],
  ['Add, pressed', '{button.primary.active.color}', '{button.primary.active.background}'],
  ['the account button', ACCOUNT_BUTTON, 'transparent'],
  ['the account button, hovered', ACCOUNT_BUTTON, '{button.text.secondary.hover.background}'],
  ['the account button, pressed', ACCOUNT_BUTTON, '{button.text.secondary.active.background}'],
  ['the name in the account menu', '{menu.color}', '{menu.background}'],
  ['the heading in the account menu', '{menu.submenu.label.color}', '{menu.submenu.label.background}'],
  ['an account menu entry', '{menu.item.color}', '{menu.background}'],
  ['an account menu entry, focused or hovered', '{menu.item.focus.color}', '{menu.item.focus.background}'],
]
// The button of the navigation panel on a phone has an icon only, for which 3:1 is the limit.
const ICON_MINIMUM = 3
const TOP_BAR_ICONS: [string, string, string][] = [
  ['the menu button', '{button.text.primary.color}', 'transparent'],
  ['the menu button, hovered', '{button.text.primary.color}', '{button.text.primary.hover.background}'],
  ['the menu button, pressed', '{button.text.primary.color}', '{button.text.primary.active.background}'],
]

// The buttons whose colour says what they do, for a reader who has chosen any of the families.
const STATES = ['', 'hover.', 'active.']
const COLOURED_BUTTONS = ['danger', 'success', 'info', 'warn'].flatMap((severity) =>
  STATES.map((state): [string, string, string] => [
    `a solid ${severity} button${state && `, ${state.slice(0, -1)}`}`,
    `{button.${severity}.${state}color}`,
    `{button.${severity}.${state}background}`,
  ]),
)
// PrimeVue gives these a background only once they are hovered.
const TEXT_BUTTONS = ['danger', 'secondary'].flatMap((severity) =>
  STATES.map((state): [string, string, string] => [
    `a ${severity} button without a fill${state && `, ${state.slice(0, -1)}`}`,
    `{button.text.${severity}.color}`,
    state ? `{button.text.${severity}.${state}background}` : 'transparent',
  ]),
)
const CHOSEN: [string, string, ...string[]][] = [
  ['a chosen entry', '{highlight.color}', '{highlight.background}'],
  ['a chosen entry with the focus', '{highlight.focus.color}', '{highlight.focus.background}'],
  ['the sorted column', '{datatable.header.cell.selected.color}', '{datatable.header.cell.selected.background}'],
  [
    'the chosen option of a toggle',
    '{togglebutton.checked.color}',
    '{togglebutton.checked.background}',
    '{togglebutton.content.checked.background}',
  ],
  ['another option of a toggle', '{togglebutton.color}', '{togglebutton.background}'],
]

/** Like declaredIn, for a colour the test cannot do without. */
function colourIn(component: string, selector: string, property = 'color'): string {
  const value = declaredIn(`src/components/${component}.vue`, selector, property)
  if (!value) throw new Error(`${component}.vue sets no ${property} for ${selector}`)
  return value
}

// Text of shared components that is fainter in the old shell, on every background it can have.
const ROW = (state: string) => colourIn('TagTreePanel', `.tag-tree-node${state}`, 'background')
const NOTE = () => colourIn('TagTreePanel', NOTE_IN_ROW)
const NOTE_IN_ROW =
  ':global(.new-shell .tag-tree-node:is(:hover, .tag-active, .tag-excluded) :is(.tag-synonyms, .tag-via))'
const COMPONENT_TEXT: [string, () => [string, string]][] = [
  ['the count of a tag', () => [colourIn('TagTreePanel', ':global(.new-shell .tag-tree-node .tag-count)'), colourIn('TagTreePanel', '.tag-count', 'background')]],
  ['a tag without a match', () => [colourIn('TagTreePanel', ':global(.new-shell .tag-tree-node.tag-dimmed:not(:hover))'), colourIn('TagTreePanel', ':global(.new-shell .tag-tree-node.tag-dimmed .tag-count)', 'background')]],
  ['an excluded tag', () => ['{text.color}', ROW('.tag-excluded')]],
  ['the synonyms of a chosen tag', () => [NOTE(), ROW('.tag-active')]],
  ['the synonyms of an excluded tag', () => [NOTE(), ROW('.tag-excluded')]],
  ['the synonyms of a hovered tag', () => [NOTE(), '{content.hover.background}']],
  ['the count of a related tag', () => [colourIn('TagFilterChips', '.related-pill'), 'transparent']],
  ['the progress of a bulk change', () => [colourIn('BulkActionBar', ':global(.new-shell .bulk-bar .bulk-progress-label)'), colourIn('BulkActionBar', '.bulk-bar', 'background')]],
  ['the order of the files', () => [colourIn('FileListTable', ':global(.new-shell .file-order-indicator:not(.transient, .failed))'), colourIn('FileListTable', '.file-order-indicator', 'background')]],
  ['the current settings page', () => [colourIn('AdminNavPanel', ':global(.new-shell .admin-nav-link.active)'), colourIn('AdminNavPanel', '.admin-nav-link.active', 'background')]],
]

/** The contrast of `text` on `backgrounds`, the lowest first, on a panel of the app. */
async function ratioOn(mode: Mode, family: string, text: string, ...backgrounds: string[]) {
  const { resolve } = await palette(mode, family)
  const behind = backgrounds.reduce((below, background) => over(resolve(background), below), resolve(SURFACE))
  return contrastOf(relativeLuminance(hex(over(resolve(text), behind)))!, relativeLuminance(hex(behind))!)
}

describe.each(['light', 'dark'] as const)('contrast in %s mode', (mode) => {
  const ratioOf = (text: string, background: string) => ratioOn(mode, 'Aura', text, background)

  describe.each(themeNames)('in the family %s', (family) => {
    it.each([...COLOURED_BUTTONS, ...TEXT_BUTTONS, ...CHOSEN])('%s is readable', async (_name, text, ...backgrounds) => {
      const ratio = await ratioOn(mode, family, text, ...backgrounds)
      expect(ratio, `${text} on ${backgrounds.join(', ')}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(MINIMUM)
    })

    it.each(COMPONENT_TEXT)('%s is readable', async (_name, colours) => {
      const ratio = await ratioOn(mode, family, ...colours())
      expect(ratio, `${colours().join(' on ')}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(MINIMUM)
    })

    it('the open entry of the panel is readable', async () => {
      const ratio = await ratioOn(mode, family, ...ACTIVE_LINK)
      expect(ratio, `${ACTIVE_LINK.join(' on ')}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(MINIMUM)
    })

    it('the text of a warning is readable', async () => {
      const own = themeColour('.new-shell:not(.dark-mode) .p-message-warn .p-message-text')
      const ratio = await ratioOn(mode, family, (mode === 'light' && own) || '{message.warn.color}', '{message.warn.background}')
      expect(ratio, ratio.toFixed(2)).toBeGreaterThanOrEqual(MINIMUM)
    })
  })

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

describe('contrast of chosen entries in light mode', () => {
  // A chosen option is drawn on a tint of the operator's colour.
  it.each(['#ff5722', '#ffeb3b', '#00e5ff', '#000000', '#ffffff'])(
    'chosen entries are readable with the brand colour %s in every family',
    async (brand) => {
      setBrandPrimary(derivePrimaryScale(brand))
      for (const family of themeNames) {
        for (const [name, text, ...backgrounds] of CHOSEN) {
          const ratio = await ratioOn('light', family, text, ...backgrounds)
          expect(ratio, `${family}, ${name}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(MINIMUM)
        }
      }
    },
  )
})

describe('contrast without a mode of its own', () => {
  // Opacity fades the text together with its background, whatever the two colours are.
  it.each([
    ['TagTreePanel', ':global(.new-shell .tag-tree-node:is(.tag-excluded, .tag-dimmed))'],
    ['TagFilterChips', ':global(.new-shell .related-pill .pill-count)'],
  ])('%s is not faded by %s', (component, selector) => {
    expect(colourIn(component, selector, 'opacity')).toBe('1')
  })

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
