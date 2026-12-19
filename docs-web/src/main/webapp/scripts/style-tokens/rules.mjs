// The stylelint rules behind `npm run lint:tokens`.
//
// A rule's message is the identity of the violation in the baseline: the enclosing at-rules
// and selectors, then the declaration or media condition, with insignificant whitespace and
// comments removed. It must stay free of line numbers, or moving code would change it.
import { createRequire } from 'node:module'
import stylelint from 'stylelint'
import { BREAKPOINTS } from './breakpoints.mjs'

// Taken from stylelint's own dependencies, so that the parsers always match it.
const requireFromStylelint = createRequire(import.meta.resolve('stylelint'))
const valueParser = requireFromStylelint('postcss-value-parser')
const selectorParser = requireFromStylelint('postcss-selector-parser')

const words = (text) => new Set(text.trim().split(/\s+/))

const CSS_WIDE = words('inherit initial unset revert revert-layer')
const MATH_FUNCTIONS = words(
  'calc min max clamp round mod rem abs sign sin cos tan asin acos atan atan2 pow sqrt hypot log exp',
)
const FONT_SIZE_KEYWORDS = words(`
  xx-small x-small small medium large x-large xx-large xxx-large smaller larger
  caption icon menu message-box small-caption status-bar
`)
// color-mix() and light-dark() are absent on purpose: they combine colours, and their
// arguments are inspected like any other value.
const COLOR_FUNCTIONS = words('rgb rgba hsl hsla hwb lab lch oklab oklch color device-cmyk')
const COLOR_NAMES = words(`
  aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet
  brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan
  darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta
  darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue
  darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey
  dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray
  green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush
  lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen
  lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey
  lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue
  mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise
  mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive
  olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred
  papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
  saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray
  slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white
  whitesmoke yellow yellowgreen
  accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext
  field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem
  selecteditemtext visitedtext
`)
// Properties that take author-defined names, where `gold` or `tan` is not a colour.
const NAME_PROPERTIES =
  /^(?:animation|anchor|container|content|counter|font|grid|page|position|quotes|scroll-timeline|timeline|transition|view-|will-change)/

const SPACING = /^(?:(?:margin|padding)(?:-(?:top|right|bottom|left|(?:block|inline)(?:-(?:start|end))?))?|(?:grid-)?(?:(?:row|column)-)?gap)$/
const RADIUS = /^border(?:-(?:top|bottom)-(?:left|right)|-(?:start|end)-(?:start|end))?-radius$/
const DIMENSION = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?([a-z]+|%)?$/i
const ANGLE = words('deg grad rad turn')

// ── Identity ──

// Quoted strings are kept as they are; everything between them loses the differences a
// formatter may introduce.
export function normalise(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\/|("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')/g, (_, string) => string ?? ' ')
    .split(/("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')/)
    .map((part, index) =>
      index % 2
        ? part
        : part
            .replace(/\s+/g, ' ')
            .replace(/ ?, ?/g, ', ')
            .replace(/\( /g, '(')
            .replace(/ \)/g, ')'),
    )
    .join('')
    .trim()
}

function scopeOf(node) {
  const scope = []
  for (let parent = node; parent && parent.type !== 'root'; parent = parent.parent) {
    if (parent.type === 'rule') scope.unshift(normalise(parent.selector))
    if (parent.type === 'atrule') scope.unshift(normalise(`@${parent.name.toLowerCase()} ${parent.params}`))
  }
  return scope.join(' | ')
}

// ── Values ──

const unprefixed = (name) => name.toLowerCase().replace(/^-(?:webkit|moz|ms|o)-/, '')
const isBlank = (node) => node.type === 'space' || node.type === 'comment'
const isSpacer = (node) => isBlank(node) || node.type === 'div'
const isToken = (name) => /^--(?:teedy|p)-/.test(name)

// A relative colour is derived from its base, so with a token as base it is not hard-coded.
// A literal in the token's fallback is still found, since the arguments are inspected too.
function isDerivedFromToken(node) {
  const [from, base] = node.nodes.filter((child) => !isBlank(child))
  if (from?.value.toLowerCase() !== 'from' || base?.type !== 'function' || base.value.toLowerCase() !== 'var') return false
  return isToken(base.nodes.find((child) => !isBlank(child))?.value ?? '')
}

function hasLiteralColor(property, value) {
  const named = !NAME_PROPERTIES.test(unprefixed(property))
  let found = false
  value.walk((node) => {
    const name = node.value.toLowerCase()
    if (node.type === 'function') {
      if (name === 'url') return false
      if (COLOR_FUNCTIONS.has(name) && !isDerivedFromToken(node)) found = true
    } else if (node.type === 'word') {
      if (/#[\da-f]{3,8}(?![\w-])/i.test(name) || (named && COLOR_NAMES.has(name))) found = true
    }
    return undefined
  })
  return found
}

// Whether a value is built only from tokens, zero, percentages, `auto` and CSS-wide keywords.
// This is an allow-list: a reference to any other custom property fails as well, because
// nothing checks the length that property holds. `safeArea` admits the insets the device
// reports for its notch and home indicator, which no token can stand in for.
function isTokenLength(node, { inMath = false, safeArea = false } = {}) {
  if (isSpacer(node)) return true
  if (node.type === 'word') {
    if (inMath) return node.value.split(/[*/]/).every((part) => /^[+-]?$/.test(part) || isTokenWord(part, true))
    return isTokenWord(node.value, false)
  }
  if (node.type !== 'function') return false
  const name = unprefixed(node.value)
  const isKnown = name === 'env' ? isSafeAreaInset : isToken
  if (name === 'var' || (safeArea && name === 'env')) {
    const [reference, ...fallback] = node.nodes.filter((child) => !isBlank(child))
    return isKnown(reference?.value ?? '') && fallback.every((child) => isTokenLength(child, { inMath, safeArea }))
  }
  const isGroup = inMath && name === ''
  return (isGroup || MATH_FUNCTIONS.has(name)) && node.nodes.every((child) => isTokenLength(child, { inMath: true, safeArea }))
}

const isSafeAreaInset = (name) => /^safe-area-inset-(?:top|right|bottom|left)$/.test(name)

function isTokenSpacing(property, node) {
  if (node.type === 'word' && node.value.toLowerCase() === 'normal') return property.endsWith('gap')
  return isTokenLength(node, { safeArea: true })
}

function isTokenWord(word, inMath) {
  const [matched, unit] = word.match(DIMENSION) ?? []
  if (matched === undefined) return word.toLowerCase() === 'auto' || CSS_WIDE.has(word.toLowerCase())
  return unit === '%' || Number.parseFloat(word) === 0 || (inMath && !unit)
}

// The `font` shorthand puts optional style and weight before the size, and the line height
// and family after it, so the size has to be located before it can be judged.
function isTokenFont(value) {
  const nodes = value.nodes.filter((node) => !isBlank(node))
  const slash = nodes.findIndex((node) => node.type === 'div' && node.value === '/')
  if (slash > 0) return isTokenLength(nodes[slash - 1])
  const literal = nodes.find((node) => {
    if (node.type !== 'word') return false
    const unit = node.value.match(DIMENSION)?.[1]?.toLowerCase()
    return (unit && !ANGLE.has(unit)) || FONT_SIZE_KEYWORDS.has(node.value.toLowerCase())
  })
  if (literal) return isTokenLength(literal)
  const functions = nodes.filter((node) => node.type === 'function')
  // With several references and no slash, which one is the size cannot be known, so one
  // token is enough, but a literal fallback in any of them is not acceptable.
  return (
    !functions.length ||
    (functions.some((node) => isTokenLength(node)) && !functions.some(hasLiteralSize))
  )
}

function hasLiteralSize(node) {
  if (node.type !== 'word') return (node.nodes ?? []).some(hasLiteralSize)
  if (FONT_SIZE_KEYWORDS.has(node.value.toLowerCase())) return true
  return DIMENSION.test(node.value) && !isTokenWord(node.value, true)
}

// ── Media conditions ──

const ALLOWED_QUERIES = new Set(BREAKPOINTS.map(({ feature, width }) => `${feature}: ${width}`))

// Yields the conditions that test the viewport width with a pair that is not in the list.
// The range syntax is never in the list, so it is always rejected.
function unknownWidths(params) {
  const unknown = []
  valueParser(params).walk((node) => {
    if (node.type !== 'function') return
    if (!node.nodes.some((child) => child.type === 'word' && /width/i.test(child.value))) return
    const condition = normalise(valueParser.stringify(node.nodes)).replace(/ ?: ?/, ': ')
    if (!ALLOWED_QUERIES.has(condition.toLowerCase())) unknown.push(`(${condition})`)
  })
  return unknown
}

// ── Selectors ──

const isGlobal = (node) => node.type === 'pseudo' && (node.value === ':global' || node.value === '::v-global')

// Yields the selectors of a list that lose a part of themselves to `:global()`. In a scoped
// block Vue replaces the whole selector with the first selector of the argument, so
// `:global(.dark-mode) .x` silently styles every `.dark-mode` element and never `.x`, and
// `:global(.a, .b)` never styles `.b`.
function partialGlobals(selectorList) {
  const partial = []
  selectorParser((list) => {
    list.each((selector) => {
      const parts = selector.nodes.filter((node) => node.type !== 'comment')
      const whole = parts.length === 1 && isGlobal(parts[0]) && parts[0].length === 1 ? parts[0] : null
      let found = false
      selector.walkPseudos((node) => {
        if (node !== whole && isGlobal(node)) found = true
      })
      if (found) partial.push({ text: normalise(String(selector)), index: parts[0].sourceIndex })
    })
  }).processSync(selectorList)
  return partial
}

// ── Plugins ──

function createRule(name, inspect) {
  const ruleName = `teedy/${name}`
  const rule = () => (root, result) => {
    inspect(root, (node, offender, index) => {
      const scope = scopeOf(node.type === 'atrule' ? node : node.parent)
      const position = index === undefined ? {} : { index, endIndex: index + 1 }
      stylelint.utils.report({ ruleName, result, node, message: scope ? `${scope} | ${offender}` : offender, ...position })
    })
  }
  return stylelint.createPlugin(ruleName, Object.assign(rule, { ruleName, messages: {} }))
}

function declarationRule(name, isViolation) {
  return createRule(name, (root, report) => {
    root.walkDecls((decl) => {
      const property = decl.prop.startsWith('--') ? decl.prop : decl.prop.toLowerCase()
      if (!isViolation(property, valueParser(decl.value))) return
      report(decl, `${property}: ${normalise(decl.value)}${decl.important ? ' !important' : ''}`)
    })
  })
}

const lengthRule = (name, properties, isAllowed) =>
  declarationRule(
    name,
    (property, value) =>
      properties.test(unprefixed(property)) && !value.nodes.every((node) => isAllowed(property, node)),
  )

const tokenRules = [
  declarationRule('color', hasLiteralColor),
  declarationRule('font-size', (property, value) => {
    if (property === 'font') return !isTokenFont(value)
    return property === 'font-size' && !value.nodes.every((node) => isTokenLength(node))
  }),
  lengthRule('spacing', SPACING, isTokenSpacing),
  lengthRule('radius', RADIUS, (_, node) => isTokenLength(node)),
  createRule('breakpoint', (root, report) => {
    root.walkAtRules(/^media$/i, (atRule) => {
      for (const condition of unknownWidths(atRule.params)) report(atRule, condition)
    })
  }),
]

const partialGlobal = createRule('partial-global', (root, report) => {
  root.walkRules(/:global|::v-global/, (rule) => {
    // The raw text still has its comments, which the position has to count.
    for (const { text, index } of partialGlobals(rule.raws.selector?.raw ?? rule.selector)) report(rule, text, index)
  })
})

export const plugins = [...tokenRules, partialGlobal]

/** The rules whose older violations the baseline lists. */
export const ruleNames = tokenRules.map(({ ruleName }) => ruleName)
/** Applies to scoped blocks only, and has no place in the baseline: such a rule never works. */
export const partialGlobalRule = partialGlobal.ruleName
