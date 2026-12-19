import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Parsed by the DOM's own CSS parser, so a comment or a malformed block cannot pass for a token.
// Vitest runs from the webapp project root (process.cwd()).
const styleElement = document.createElement('style')
styleElement.textContent = readFileSync(resolve(process.cwd(), 'src/assets/teedy-tokens.css'), 'utf8')
document.head.appendChild(styleElement)
const rules = Array.from(styleElement.sheet!.cssRules)

function tokensIn(list: CSSRule[], selector: string): Record<string, string> {
  const tokens: Record<string, string> = {}
  for (const rule of list as CSSStyleRule[]) {
    if (rule.selectorText !== selector) continue
    for (const name of Array.from(rule.style)) tokens[name] = rule.style.getPropertyValue(name).trim()
  }
  return tokens
}

const light = tokensIn(rules, ':root')
const dark = { ...light, ...tokensIn(rules, '.dark-mode') }
const reducedMotion = tokensIn(
  (rules as CSSMediaRule[])
    .filter((rule) => rule.media?.mediaText === '(prefers-reduced-motion: reduce)')
    .flatMap((rule) => Array.from(rule.cssRules)),
  ':root',
)

function scale(tokens: Record<string, string>, prefix: string): [string, string][] {
  return Object.entries(tokens).filter(([name]) => name.startsWith(`--teedy-${prefix}-`))
}

// Rem, so both scales follow the reader's browser font size; 16px is the default root size.
function remAsPx(value: string): number {
  expect(value).toMatch(/^[\d.]+rem$/)
  return parseFloat(value) * 16
}

describe('design tokens', () => {
  it('offers the six text sizes and the seven spacing steps, in rem', () => {
    expect(scale(light, 'font-size').map(([, value]) => remAsPx(value))).toEqual([12, 13, 14, 16, 20, 24])
    expect(scale(light, 'space').map(([, value]) => remAsPx(value))).toEqual([4, 8, 12, 16, 24, 32, 48])
  })

  it('keeps the family-dependent radius next to the three fixed ones', () => {
    expect(light['--teedy-radius']).toBe('var(--p-content-border-radius, 6px)')
    expect(scale(light, 'radius').map(([name]) => name)).toEqual([
      '--teedy-radius-sm',
      '--teedy-radius-md',
      '--teedy-radius-lg',
    ])
  })

  it('gives every elevation a shadow strong enough to show on a dark surface', () => {
    const elevations = scale(dark, 'elevation')
    expect(elevations).toHaveLength(3)
    for (const [name, shadow] of elevations) {
      const alpha = Number(shadow.match(/rgba\(0, 0, 0, ([\d.]+)\)$/)?.[1])
      expect(alpha, name).toBeGreaterThanOrEqual(0.3)
    }
  })

  it('stops every motion duration for a reader who asks for reduced motion', () => {
    const durations = scale(light, 'duration').map(([name]) => name)
    expect(durations).toHaveLength(2)
    // `0s`, not `0`: a unitless zero is not a valid CSS time and would drop the whole transition.
    expect(reducedMotion).toEqual(Object.fromEntries(durations.map((name) => [name, '0s'])))
  })

  it('draws the focus ring in the primary colour of the running theme', () => {
    expect(light['--teedy-focus-ring']).toContain('var(--p-primary-color')
    expect(light['--teedy-focus-ring-offset']).toBe('2px')
  })
})
