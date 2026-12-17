import { describe, it, expect, afterEach, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { i18n, setLocale } from '../i18n'
import { SUPPORTED_LANGUAGES, languageLabel, languageOptions } from './languages'

const APP_LOCALES = ['en', 'de', 'es', 'fr', 'it', 'pt', 'pl', 'el', 'ru', 'zh_CN', 'zh_TW', 'sq_AL']

afterEach(async () => {
  await setLocale('en')
})

describe('document-language names follow the UI locale (TEEDY-240)', () => {
  it('names languages in English while the UI is English', () => {
    expect(languageLabel('eng')).toBe('English')
    expect(languageLabel('deu')).toBe('German')
    expect(languageLabel('fra')).toBe('French')
  })

  it('names languages in German once the UI is German', async () => {
    await setLocale('de')
    expect(languageLabel('eng')).toBe('Englisch')
    expect(languageLabel('deu')).toBe('Deutsch')
    expect(languageLabel('chi_sim')).toBe('Chinesisch (vereinfacht)')
    expect(languageLabel('chi_tra')).toBe('Chinesisch (traditionell)')
  })

  it('keeps an unknown code readable as the raw code', async () => {
    await setLocale('de')
    expect(languageLabel('xyz')).toBe('xyz')
  })

  it.each(APP_LOCALES)('resolves every OCR language to a real name in the %s UI', async (locale) => {
    await setLocale(locale)
    for (const { value } of SUPPORTED_LANGUAGES) {
      const label = languageLabel(value)
      expect(label, value).not.toBe('')
      expect(label, value).not.toBe(value)
    }
  })

  it('builds picker options in the UI language, keeping the code order', async () => {
    await setLocale('de')
    const options = languageOptions()
    expect(options.map((o) => o.value)).toEqual(SUPPORTED_LANGUAGES.map((l) => l.value))
    expect(options.find((o) => o.value === 'fra')?.label).toBe('Französisch')
  })

  it('re-renders a language name on a runtime locale switch', async () => {
    const Probe = defineComponent({ render: () => h('span', languageLabel('eng')) })
    const wrapper = mount(Probe, { global: { plugins: [i18n] } })
    expect(wrapper.text()).toBe('English')

    await setLocale('de')
    await nextTick()
    expect(wrapper.text()).toBe('Englisch')
  })
})

// Intl.DisplayNames is missing on older engines (Safari < 14.1, older embedded WebViews), and a
// broken ICU build can throw from the constructor or from of(). A language name is a label,
// not something worth an unrendered table row, so each failure falls back to the raw code.
describe('language names without a working Intl.DisplayNames', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubDisplayNames(value: unknown) {
    // Everything else still resolves to the real Intl through the prototype.
    vi.stubGlobal('Intl', Object.assign(Object.create(Intl), { DisplayNames: value }))
  }

  it('returns the raw code when the constructor is missing', () => {
    stubDisplayNames(undefined)
    expect(() => languageLabel('eng')).not.toThrow()
    expect(languageLabel('eng')).toBe('eng')
  })

  it('returns the raw code when construction throws', () => {
    stubDisplayNames(function () {
      throw new RangeError('Incorrect locale information provided')
    })
    expect(languageLabel('eng')).toBe('eng')
  })

  it('returns the raw code when of() throws', () => {
    stubDisplayNames(function () {
      return {
        of() {
          throw new RangeError('invalid_argument')
        },
      }
    })
    expect(languageLabel('eng')).toBe('eng')
  })
})
