import { describe, it, expect, afterEach } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { mount } from '@vue/test-utils'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { i18n, setLocale } from '../i18n'
import { formatDate, formatDateTime, DATE_LONG, DATE_NUMERIC, DATETIME_SHORT } from './formatters'

// Noon UTC keeps the calendar day the same in every runner timezone from UTC-11 to UTC+11,
// so the date part of each expectation cannot drift with the host's TZ.
const TS = Date.UTC(2026, 8, 10, 12, 0, 0)

afterEach(async () => {
  await setLocale('en')
})

describe('formatDate follows the active vue-i18n locale (TEEDY-240)', () => {
  it('renders the English short form while the UI is English', () => {
    expect(formatDate(TS)).toBe('Sep 10, 2026')
  })

  it('renders the German short form once the UI is German, whatever the browser default', async () => {
    await setLocale('de')
    expect(formatDate(TS)).toBe('10. Sept. 2026')
  })

  it('accepts the underscore locale ids the app uses (zh_CN) instead of throwing', async () => {
    await setLocale('zh_CN')
    expect(formatDate(TS)).toBe('2026年9月10日')
  })

  it('accepts a string timestamp, as the API sometimes sends one', async () => {
    await setLocale('de')
    expect(formatDate(String(TS))).toBe('10. Sept. 2026')
  })

  it('takes per-site option presets without losing the locale', async () => {
    await setLocale('de')
    expect(formatDate(TS, DATE_LONG)).toBe('10. September 2026')
    expect(formatDate(TS, DATE_NUMERIC)).toBe('10.9.2026')
  })
})

describe('formatDateTime follows the active vue-i18n locale (TEEDY-240)', () => {
  it('renders date and time in German order and 24-hour clock', async () => {
    await setLocale('de')
    expect(formatDateTime(TS)).toMatch(/^10\.9\.2026, \d{2}:\d{2}:\d{2}$/)
  })

  it('renders the short preset with an abbreviated month and no seconds', async () => {
    await setLocale('de')
    expect(formatDateTime(TS, DATETIME_SHORT)).toMatch(/^10\. Sept\. 2026, \d{2}:\d{2}$/)
  })
})

describe('a rendered date re-renders on a runtime locale switch', () => {
  it('updates without a remount when the UI language changes', async () => {
    const Probe = defineComponent({ render: () => h('span', formatDate(TS)) })
    const wrapper = mount(Probe, { global: { plugins: [i18n] } })
    expect(wrapper.text()).toBe('Sep 10, 2026')

    await setLocale('de')
    await nextTick()
    expect(wrapper.text()).toBe('10. Sept. 2026')
  })
})

// The ticket's root cause was a dozen local formatters each passing `undefined` (or a raw
// `zh_CN` id, which Intl rejects) and so following the browser instead of the UI. This scan
// fails on any new call of that shape anywhere in the SPA source, so the next view that grows
// its own date formatter cannot silently reintroduce it.
describe('no SPA source formats a date or number with a browser-default or raw app locale', () => {
  const SRC = join(__dirname, '..')
  // Matched against the WHOLE file text, never line by line: `\s*` then spans the newline of a
  // call whose arguments are wrapped onto the following lines.
  const BROWSER_DEFAULT = /\.toLocale(?:Date|Time)?String\(\s*(?:\)|undefined\b|locale(?:\.value)?\s*[,)])/g

  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return sources(path)
      return /\.(vue|ts)$/.test(name) && !/\.spec\.ts$/.test(name) ? [path] : []
    })
  }

  // Line numbers (1-based) where each offending call starts in one source text.
  function offendingLines(text: string): number[] {
    return [...text.matchAll(BROWSER_DEFAULT)].map((m) => text.slice(0, m.index).split('\n').length)
  }

  it('catches a call whose arguments are spread over several lines', () => {
    const fixture = [
      'function f(ts: number) {',
      '  return new Date(ts).toLocaleDateString(',
      '    undefined,',
      "    { month: 'long' },",
      '  )',
      '}',
    ].join('\n')
    expect(offendingLines(fixture)).toEqual([2])
  })

  it('catches the one-line shapes and passes a call given the active locale', () => {
    const fixture = [
      'a.toLocaleString()',
      'b.toLocaleDateString(undefined, opts)',
      'c.toLocaleString(locale)',
      'd.toLocaleDateString(activeLocaleTag(), opts)',
    ].join('\n')
    expect(offendingLines(fixture)).toEqual([1, 2, 3])
  })

  it('finds no offending call site', () => {
    const offenders = sources(SRC).flatMap((file) =>
      offendingLines(readFileSync(file, 'utf8')).map((n) => `${relative(SRC, file)}:${n}`),
    )
    expect(offenders).toEqual([])
  })
})
