import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { Browser, BrowserContext } from '@playwright/test'
import { carryShell, expectedShell, expectShellFromNowOn, selectedShell, takeShellViolations } from './shell'

// The pure half of e2e/shell.ts: which values E2E_SHELL accepts, what counts as a wrong page, and that
// the lint configuration still refuses a spec that opens a browser of its own. No browser is started.

describe('E2E_SHELL', () => {
  it('means the old shell when unset', () => {
    vi.stubEnv('E2E_SHELL', undefined)
    expect(selectedShell()).toBe('old')
    vi.unstubAllEnvs()
  })

  it('accepts the two names and nothing else', () => {
    expect(selectedShell('old')).toBe('old')
    expect(selectedShell('new')).toBe('new')
    for (const value of ['', 'New', 'OLD', ' new', 'both', '1']) expect(() => selectedShell(value)).toThrow(/E2E_SHELL/)
  })
})

describe('the prepared browser', () => {
  type Report = { address: string; shells: string[]; publicScreen: boolean }

  // Stands in for the browser process. What is tested is the wrapper around it and its verdicts.
  function fakeBrowser() {
    const reporters = new Map<unknown, (report: Report) => void>()
    const opened: unknown[] = []
    const browser = {
      newContext: async (options?: unknown) => {
        opened.push(options)
        const context = {
          addInitScript: async () => {},
          exposeBinding: async (_: string, fn: (source: { context: unknown }, report: Report) => void) => {
            reporters.set(context, (report) => fn({ context }, report))
          },
        }
        return context
      },
    }
    return { browser: browser as unknown as Browser, opened, report: (c: BrowserContext, r: Report) => reporters.get(c)!(r) }
  }

  it('passes the options of a context through and prepares a browser only once', async () => {
    const { browser, opened } = fakeBrowser()
    const { newContext } = carryShell(browser)
    expect(carryShell(browser).newContext).toBe(newContext)
    const options = { storageState: { cookies: [], origins: [] }, locale: 'de' }
    await browser.newContext(options)
    expect(opened).toEqual([options])
  })

  it('finds the wrong, the missing and the doubled marker, and a shell around a public screen', async () => {
    const { browser, report } = fakeBrowser()
    const context = await carryShell(browser).newContext()
    expectShellFromNowOn(context, 'new')
    const page = { address: '#/document', publicScreen: false }

    report(context, { ...page, shells: ['new'] })
    expect(takeShellViolations()).toEqual([])

    for (const shells of [['old'], ['unmarked'], ['new', 'new'], ['new', 'old']]) {
      report(context, { ...page, shells })
      expect(takeShellViolations(), shells.join()).toHaveLength(1)
    }
    report(context, { address: '#/login', shells: ['new'], publicScreen: true })
    expect(takeShellViolations()).toEqual([expect.stringContaining('public screen')])
    expect(takeShellViolations()).toEqual([])
  })

  it('judges every context by its own expectation', async () => {
    const { browser } = fakeBrowser()
    const one = await carryShell(browser).newContext()
    const other = await browser.newContext()
    const before = expectedShell(other)
    expectShellFromNowOn(one, before === 'old' ? 'new' : 'old')
    expect(expectedShell(one)).not.toBe(before)
    expect(expectedShell(other)).toBe(before)
  })
})

describe('a spec that would open an unprepared browser', () => {
  let eslint: ESLint
  beforeAll(() => {
    eslint = new ESLint()
  })

  const refused = async (code: string, filePath = 'e2e/example.spec.ts') => {
    const [result] = await eslint.lintText(code, { filePath })
    expect(result.messages.filter((m) => m.fatal)).toEqual([])
    return result.messages.filter((m) => /^no-restricted-(imports|properties)$/.test(m.ruleId ?? '')).length
  }

  it.each([
    ["import { test } from '@playwright/test'"],
    ["import { test as base } from '@playwright/test'"],
    ["import { chromium } from '@playwright/test'"],
    ["import * as pw from '@playwright/test'"],
    ["import pw from '@playwright/test'"],
    ["import { chromium } from 'playwright'"],
    ["import { test } from 'playwright/test'"],
    ["import { chromium } from './fixtures'\nawait chromium.launch()"],
    ["import { firefox } from './fixtures'\nawait firefox.launchPersistentContext('')"],
    ["import { chromium } from './fixtures'\nawait chromium['connectOverCDP']('http://127.0.0.1')"],
    ["import { chromium } from './fixtures'\nconst { launch } = chromium\nawait launch()"],
    ["import { test } from './fixtures'\ntest('x', async ({ playwright }) => { await playwright.chromium.launch() })"],
  ])('is refused: %s', async (code) => {
    expect(await refused(code)).toBeGreaterThan(0)
  })

  it('is refused in a helper file as well', async () => {
    expect(await refused("import { chromium } from '@playwright/test'\nawait chromium.launch()", 'e2e/another-helper.ts')).toBe(2)
    expect(await refused("import { chromium } from './fixtures'\nawait chromium.launch()", 'e2e/helpers.ts')).toBe(1)
  })

  it.each([
    ["import { test } from './fixtures'\ntest('x', async ({ browser }) => { await browser.newContext() })"],
    ["import { test } from './fixtures'\ntest('x', async ({ page }) => { await page.context().browser()!.newContext() })"],
    ["import { type Page, type Locator } from '@playwright/test'\nexport type A = [Page, Locator]"],
    ["import { request } from './fixtures'\nawait request.newContext()"],
    // Only code counts, not text that mentions it.
    ["// import { chromium } from '@playwright/test'\nexport const text = 'await chromium.launch()'"],
  ])('is allowed: %s', async (code) => {
    expect(await refused(code)).toBe(0)
  })
})
