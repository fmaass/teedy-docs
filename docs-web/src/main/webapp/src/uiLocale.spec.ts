import { describe, it, expect, afterEach } from 'vitest'
import { i18n, setLocale } from './i18n'
import { activeLocaleTag } from './uiLocale'
import { languageLabel } from './constants/languages'

afterEach(async () => {
  await setLocale('en')
})

describe('the formatter locale mirror stays in step with vue-i18n', () => {
  it('follows every switch, including the underscore ids', async () => {
    await setLocale('sq_AL')
    expect(activeLocaleTag()).toBe('sq-AL')
    await setLocale('de')
    expect(activeLocaleTag()).toBe('de')
  })

  // Two switches issued back to back (a double click on the language picker) must leave the
  // formatters on the same locale vue-i18n ended on, not on whichever finished loading first.
  it('agrees with vue-i18n after two switches race', async () => {
    await Promise.all([setLocale('de'), setLocale('fr')])
    expect(activeLocaleTag()).toBe(i18n.global.locale.value.replace('_', '-'))
  })
})

describe('language names at the edges', () => {
  it('leaves a document without a language blank rather than inventing a name', async () => {
    await setLocale('de')
    expect(languageLabel('')).toBe('')
  })
})
