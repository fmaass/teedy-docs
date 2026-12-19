import { test, expect, type Browser, type BrowserContext, type Page } from './fixtures'
import {
  unique,
  login,
  deleteDocApi,
  deleteUserApi,
  expectNoShell,
  expectRouteReady,
  expectShell,
  gotoRaw,
  gotoRouteReady,
  ROUTE_ROOT,
} from './helpers'
import { expectShellFromNowOn, SHELL, SHELL_STORAGE_KEY, type ShellName } from './shell'

// The choice between the two application shells: the switch in the account settings, which screens have a
// shell at all, and that nothing depends on the browser being able to store the choice.

const OTHER: ShellName = SHELL === 'old' ? 'new' : 'old'
const SIGNED_OUT = { cookies: [], origins: [] }
const PASSWORD = 'ShellPass123'

const storedShell = (page: Page) => page.evaluate((key) => localStorage.getItem(key), SHELL_STORAGE_KEY)

async function seedDocument(page: Page, title: string): Promise<string> {
  const res = await page.request.put('/api/document', { form: { title, language: 'eng' } })
  expect(res.ok(), `seeding the document must succeed (HTTP ${res.status()})`).toBe(true)
  return (await res.json()).id
}

async function seedUser(admin: Page, username: string): Promise<void> {
  const res = await admin.request.put('/api/user', {
    form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
  })
  expect(res.ok(), `seeding the user must succeed (HTTP ${res.status()})`).toBe(true)
}

const userName = () => unique('shell').replace(/[^a-z0-9]/gi, '').toLowerCase()

test('the switch changes the shell in both directions, keeps the address and outlives a reload', async ({ page }) => {
  const address = '/#/settings/account'
  await gotoRouteReady(page, address, ROUTE_ROOT.settingsAccount)
  const toggle = page.getByRole('switch', { name: 'New interface (preview)' })
  await expect(toggle).toBeChecked({ checked: SHELL === 'new' })

  const writes: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(`${request.method()} ${request.url()}`)
  })

  for (const shell of [OTHER, SHELL]) {
    await page.evaluate(() => {
      ;(window as Window & { __before?: boolean }).__before = true
    })
    expectShellFromNowOn(page.context(), shell)
    await toggle.click()
    await expectShell(page)
    await expectRouteReady(page, address, ROUTE_ROOT.settingsAccount)
    await expect(toggle).toBeChecked({ checked: shell === 'new' })
    expect(
      await page.evaluate(() => '__before' in window),
      'the shell came with a fresh document and was not exchanged in the running one',
    ).toBe(false)
    expect(await storedShell(page)).toBe(shell === 'new' ? 'new' : null)

    await page.reload()
    await expectRouteReady(page, address, ROUTE_ROOT.settingsAccount)
  }

  expect(writes, 'the choice stays in the browser').toEqual([])
})

test('signing out keeps the choice of this browser', async ({ browser }) => {
  const context = await browser.newContext({ storageState: SIGNED_OUT })
  const page = await context.newPage()
  await login(page, 'admin', 'admin')
  await page.evaluate((key) => localStorage.setItem(key, 'new'), SHELL_STORAGE_KEY)
  await page.getByRole('button', { name: 'Logout' }).click()
  await expectRouteReady(page, '/#/login?local=1', ROUTE_ROOT.login)
  expect(await storedShell(page)).toBe('new')

  expectShellFromNowOn(context, 'new')
  await login(page, 'admin', 'admin')
  await context.close()
})

test('login, both password-reset addresses and a share link have no shell, signed in or not', async ({
  page,
  browser,
  cleanup,
}) => {
  // Eight cold starts of the app.
  test.slow()
  const title = unique('shell-share')
  const id = await seedDocument(page, title)
  cleanup.defer('purge the shared document', () => deleteDocApi(page.request, id))
  const share = await page.request.put('/api/share', { form: { id, name: 'shell' } })
  expect(share.ok()).toBe(true)
  const shareId = (await share.json()).id

  const visitor = await browser.newContext({ storageState: SIGNED_OUT })
  cleanup.defer('close the visitor', () => visitor.close())

  for (const [who, context] of [['signed in', page.context()], ['signed out', visitor]] as [string, BrowserContext][]) {
    const me = await (await context.request.get('/api/user')).json()
    expect(me.anonymous, `the ${who} visitor really is ${who}`).toBe(who === 'signed out')

    for (const [address, screen] of [
      ['/#/login?local=1', '#login-user'],
      ['/#/password-reset/not-a-real-key', '#reset-pass'],
      // The address in mails that were sent by older versions.
      ['/#/passwordreset/not-a-real-key', '#reset-pass'],
      [`/#/share/${id}/${shareId}`, ROUTE_ROOT.shareView],
    ]) {
      // A page of its own, so that every address is opened cold and not from the one before it.
      const opened = await context.newPage()
      // raw: two of the four are redirected or rendered without a route root of their own.
      await gotoRaw(opened, address)
      await expect(opened.locator(screen), `${address} opens for the ${who} visitor`).toBeVisible()
      await expectNoShell(opened)
      await opened.close()
    }
  }
})

test('an ordinary user who opens an administrator address cold lands on the documents, in both shells', async ({
  page,
  browser,
  cleanup,
}) => {
  const username = userName()
  await seedUser(page, username)
  cleanup.defer('delete the created user', () => deleteUserApi(page.request, username))

  const context = await browser.newContext({ storageState: SIGNED_OUT })
  cleanup.defer('close the ordinary user', () => context.close())
  const start = await context.newPage()
  await login(start, username, PASSWORD)

  for (const shell of ['old', 'new'] as const) {
    await start.evaluate(([key, value]) => localStorage.setItem(key, value), [SHELL_STORAGE_KEY, shell])
    expectShellFromNowOn(context, shell)

    const cold = await context.newPage()
    const adminCalls: string[] = []
    cold.on('request', (request) => {
      if (request.url().includes('/api/user/list')) adminCalls.push(request.url())
    })
    // raw: the guard redirects, so the landing address is deliberately not the requested one.
    await gotoRaw(cold, '/#/settings/users')
    await expectRouteReady(cold, '/#/document', ROUTE_ROOT.documentList)
    await expect(cold.locator(ROUTE_ROOT.settingsUsers)).toHaveCount(0)
    expect(adminCalls, 'the administrator screen never started').toEqual([])
    await cold.close()
  }
})

test.describe('with localStorage blocked', () => {
  // What a browser does when it is told to block site data: the property itself throws.
  async function blockedContext(browser: Browser): Promise<{ context: BrowserContext; errors: string[] }> {
    const context = await browser.newContext({ storageState: SIGNED_OUT })
    await context.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          throw new DOMException('Access is denied for this document.', 'SecurityError')
        },
      })
    })
    // The choice cannot be read, so this is the old shell also in a run for the new one.
    expectShellFromNowOn(context, 'old')
    const errors: string[] = []
    context.on('weberror', (error) => errors.push(error.error().message))
    return { context, errors }
  }

  test('sign-in, the documents, a deep link and sign-out work in the old shell', async ({ page, browser, cleanup }) => {
    const title = unique('shell-blocked')
    const id = await seedDocument(page, title)
    cleanup.defer('purge the document', () => deleteDocApi(page.request, id))
    const { context, errors } = await blockedContext(browser)
    cleanup.defer('close the blocked browser', () => context.close())

    const blocked = await context.newPage()
    await login(blocked, 'admin', 'admin')
    await expectRouteReady(blocked, '/#/document', ROUTE_ROOT.documentList)
    expect(
      await blocked.evaluate(() => {
        try {
          return window.localStorage === undefined
        } catch {
          return 'blocked'
        }
      }),
    ).toBe('blocked')

    // Changing a view writes a preference; the view changes although it cannot be kept.
    await blocked.locator('.view-mode-toggle').getByText('Gallery', { exact: true }).click()
    await expect(blocked.locator('.doc-gallery')).toBeVisible()

    const deepLink = await context.newPage()
    await gotoRouteReady(deepLink, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
    await expect(deepLink.getByRole('heading', { name: title })).toBeVisible()

    await deepLink.getByRole('button', { name: 'Logout' }).click()
    await expectRouteReady(deepLink, '/#/login?local=1', ROUTE_ROOT.login)
    await expect(deepLink.locator('#login-user')).toBeVisible()
    expect(errors, 'no storage error escapes').toEqual([])
  })

  test('the switch says that the choice cannot be saved and leaves the page alone', async ({ browser, cleanup }) => {
    const { context, errors } = await blockedContext(browser)
    cleanup.defer('close the blocked browser', () => context.close())
    const blocked = await context.newPage()
    await login(blocked, 'admin', 'admin')
    await gotoRouteReady(blocked, '/#/settings/account', ROUTE_ROOT.settingsAccount)
    await blocked.locator('#account-current-pass').fill('typed before')

    const toggle = blocked.getByRole('switch', { name: 'New interface (preview)' })
    await toggle.click()
    await expect(blocked.getByText('The choice could not be saved in this browser.')).toBeVisible()
    await expect(toggle).not.toBeChecked()
    await expectShell(blocked)
    await expect(blocked.locator('#account-current-pass')).toHaveValue('typed before')
    expect(errors).toEqual([])
  })
})
