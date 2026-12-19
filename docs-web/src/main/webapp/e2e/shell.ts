import type { Browser, BrowserContext } from '@playwright/test'

// Which application shell a run exercises, and how that choice reaches the browser.
//
// The app picks its shell from localStorage, and a run opens browser contexts in many ways: the default
// fixture, `browser.newContext()` in a spec, a spec with cleared or with its own storageState, the sign-in
// of global setup, popups. They all end in `newContext` of one Browser object, so that is the one place
// prepared here. The lint rules for e2e/ in eslint.config.js keep specs from obtaining any other Browser.

export type ShellName = 'old' | 'new'

/** An unknown value stops the run: falling back would report a suite for a shell it never opened. */
export function selectedShell(value: string | undefined = process.env.E2E_SHELL): ShellName {
  if (value === undefined) return 'old'
  if (value === 'old' || value === 'new') return value
  throw new Error(`E2E_SHELL must be "old" or "new" (or unset, which means "old"), not ${JSON.stringify(value)}.`)
}

export const SHELL: ShellName = selectedShell()

export const SHELL_STORAGE_KEY = 'teedy-shell'
const SEEDED_KEY = 'teedy-e2e-shell-seeded'
const REPORT_BINDING = '__teedyReportShell'

/** Every screen that is public, by its own root. None of them may ever be inside a shell. */
const PUBLIC_SCREENS = ['.teedy-login', '.share-page']

const expectedShells = new WeakMap<BrowserContext, ShellName>()

/** The shell a signed-in page of this context has to show. */
export function expectedShell(context: BrowserContext): ShellName {
  return expectedShells.get(context) ?? SHELL
}

/** For a test that changes the shell itself, or that keeps the app from reading the choice. */
export function expectShellFromNowOn(context: BrowserContext, shell: ShellName): void {
  expectedShells.set(context, shell)
}

/** For a spec about the new shell, whichever shell the run is for. To be called before the first page opens. */
export async function enterNewShell(context: BrowserContext): Promise<void> {
  expectShellFromNowOn(context, 'new')
  await context.addInitScript((key) => {
    try {
      localStorage.setItem(key, 'new')
    } catch {
      // about:blank has no storage.
    }
  }, SHELL_STORAGE_KEY)
}

interface ShellReport {
  address: string
  /**
   * The marker of every shell on the page; `unmarked` for a main landmark outside all of them. Empty for a
   * signed-in screen without any shell.
   */
  shells: string[]
  publicScreen: boolean
}

let violations: string[] = []

/** What the pages of all contexts have shown wrongly since the last call. */
export function takeShellViolations(): string[] {
  const taken = violations
  violations = []
  return taken
}

function judge(context: BrowserContext, report: ShellReport): void {
  const expected = expectedShell(context)
  if (report.publicScreen) {
    violations.push(`${report.address}: a public screen is inside a shell (${report.shells.join(', ')})`)
  } else if (report.shells.length !== 1 || report.shells[0] !== expected) {
    violations.push(`${report.address}: expected the ${expected} shell, the page shows: ${report.shells.join(', ') || 'no shell'}`)
  }
}

// Once per context and not on every load: a test that switches the shell has to find its own choice after
// the reload. The mark lives in the same storage as the choice, so both go together into a saved
// storageState. Only a new-shell run writes anything; the old one exercises the real default.
function seedShell({ key, seededKey }: { key: string; seededKey: string }): void {
  try {
    if (localStorage.getItem(seededKey) !== null) return
    localStorage.setItem(seededKey, '1')
    localStorage.setItem(key, 'new')
  } catch {
    // about:blank has no storage, and a test may block it on purpose.
  }
}

// Reports from inside the page, because no helper sees every page: specs sign in by hand, open popups and
// reload. Watching the DOM also catches a wrong shell that is only there for a moment.
//
// A screen is whatever the app has put into its root element; while it starts, there is nothing but
// placeholders in it. Every screen that is not public needs a shell, with one exception: a sign-out takes
// the shell away and leaves the screen until the document has been replaced. So a missing shell counts
// unless this document has shown one since its last public screen.
function watchShell({ binding, publicScreens }: { binding: string; publicScreens: string[] }): void {
  if (window.top !== window) return
  const report = (window as unknown as Record<string, (r: unknown) => Promise<void>>)[binding]
  let last = ''
  let hadShell = false
  new MutationObserver(() => {
    const shells = Array.from(document.querySelectorAll('[data-shell]'), (el) => el.getAttribute('data-shell'))
    const main = document.getElementById('main-content')
    if (main && !main.closest('[data-shell]')) shells.push('unmarked')
    const publicScreen = document.querySelector(publicScreens.join(',')) !== null
    const missing = !shells.length && !publicScreen && !hadShell && document.querySelector('#app > *') !== null
    if (shells.length || publicScreen) hadShell = !publicScreen
    const state = JSON.stringify([shells, publicScreen, missing])
    if (state === last) return
    last = state
    // The page may be gone before the call returns.
    if (shells.length || missing) report({ address: location.hash, shells, publicScreen }).catch(() => {})
  }).observe(document, { childList: true, subtree: true })
}

const prepared = new WeakSet<Browser>()

/** Makes every context this browser opens from now on use and report the shell of this run. */
export function carryShell(browser: Browser): Browser {
  if (prepared.has(browser)) return browser
  prepared.add(browser)
  const newContext = browser.newContext.bind(browser)
  // `browser.newPage()` and the built-in `context` fixture go through this method too.
  browser.newContext = async (options) => {
    const context = await newContext(options)
    await context.exposeBinding(REPORT_BINDING, ({ context: source }, report: ShellReport) => judge(source, report))
    if (SHELL === 'new') {
      await context.addInitScript(seedShell, { key: SHELL_STORAGE_KEY, seededKey: SEEDED_KEY })
    }
    await context.addInitScript(watchShell, { binding: REPORT_BINDING, publicScreens: PUBLIC_SCREENS })
    return context
  }
  return browser
}
