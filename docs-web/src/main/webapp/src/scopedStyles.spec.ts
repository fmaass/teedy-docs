import { describe, expect, it } from 'vitest'
import { compileStyle, parse } from 'vue/compiler-sfc'

// In a scoped block Vue replaces a whole selector with the argument of `:global()` and keeps only the
// first entry of a list in it. `:global(.dark-mode) .x` therefore styles the root element and never
// `.x`, without an error anywhere.

const components = import.meta.glob<string>('./**/*.vue', { query: '?raw', import: 'default', eager: true })

/** The selector of every rule, in order. */
function selectorsOf(source: string, scoped: boolean): string[] {
  const { errors, rawResult } = compileStyle({ source, filename: 'sample.css', id: 'data-v-sample', scoped })
  expect(errors).toEqual([])
  const selectors: string[] = []
  rawResult!.root!.walkRules((rule) => void selectors.push(rule.selector))
  return selectors
}

/** The classes, ids and states a selector names, without Vue's own pseudo-classes. */
function namesIn(selector: string): string[] {
  return (selector.match(/[.#:][a-z][\w-]*/gi) ?? []).filter((name) => ![':global', ':deep', ':slotted'].includes(name))
}

/** The selectors of a scoped block that lose one of their names when Vue compiles them. */
function selectorsLosingNames(css: string): string[] {
  const written = selectorsOf(css, false)
  const compiled = selectorsOf(css, true)
  expect(compiled).toHaveLength(written.length)
  return written.filter((selector, index) => {
    const left = namesIn(compiled[index])
    return namesIn(selector).some((name) => {
      const found = left.indexOf(name)
      if (found >= 0) left.splice(found, 1)
      return found < 0
    })
  })
}

describe('scoped styles', () => {
  it.each([
    ':global(.dark-mode) .a',
    '.a :global(.b)',
    ':global(.a):hover',
    ':global(.a) :deep(.b)',
    ':global(.a, .b)',
    '.a, :global(.b) .c',
  ])('%s is recognised as losing a part', (selector) => {
    expect(selectorsLosingNames(`${selector} { top: 0; }`)).toEqual([selector])
  })

  it.each([
    '.dark-mode .a :deep(.b)',
    '.dark-mode .a :deep(.b button:is(:hover, :focus, .c) .d)',
    ':global(.a .b > .c)',
    ':global(.a), :global(.b)',
  ])('%s is recognised as complete', (selector) => {
    expect(selectorsLosingNames(`@media (max-width: 1024px) { ${selector} { top: 0; } }`)).toEqual([])
  })

  it('reach the elements their selectors name, in every component', () => {
    const blocks = Object.entries(components).flatMap(([file, source]) =>
      parse(source, { filename: file })
        .descriptor.styles.filter((style) => style.scoped)
        .map((style) => ({ file, css: style.content })),
    )
    expect(blocks.length).toBeGreaterThan(0)
    expect(blocks.flatMap(({ file, css }) => selectorsLosingNames(css).map((selector) => `${file}: ${selector}`))).toEqual([])
  })
})
