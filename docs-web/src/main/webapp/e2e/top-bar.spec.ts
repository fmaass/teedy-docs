import { test, expect, type Browser, type Locator, type Page } from './fixtures'
import {
  accountButton,
  closeNav,
  deleteDocApi,
  deleteTagApi,
  deleteUserApi,
  expectResponseOk,
  expectRouteReady,
  expectShell,
  gotoDocumentList,
  gotoRouteReady,
  isMobileViewport,
  listSearch,
  login,
  menuButton,
  openAbout,
  openAccountMenu,
  openNav,
  ROUTE_ROOT,
  signOut,
  unique,
  uniqueTag,
} from './helpers'
import { enterNewShell } from './shell'

// The top bar of the new shell: search, Add, the account menu and the appearance. Every test opens the new
// shell itself, so it runs in both jobs; the appearance is only changed for accounts made for it, because
// the shared administrator's would follow the other specs around.

const SIGNED_OUT = { cookies: [], origins: [] }
const PASSWORD = 'TopBarPass123'

const searchField = (page: Page) => page.locator('.top-bar').getByRole('searchbox', { name: 'Search documents' })
const html = (page: Page) => page.locator('html')
const styleOf = (element: Locator, property: string) =>
  element.evaluate((el, name) => getComputedStyle(el).getPropertyValue(name).trim(), property)

async function seedUser(admin: Page, name = unique('topbar')): Promise<string> {
  const username = name.replace(/[^a-z0-9]/gi, '').toLowerCase()
  const res = await admin.request.put('/api/user', {
    form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
  })
  await expectResponseOk(res, 'create the user')
  return username
}

/** A browser of its own: another device, with the new shell and its own system preference. */
async function openDevice(browser: Browser, colorScheme: 'light' | 'dark') {
  const context = await browser.newContext({ storageState: SIGNED_OUT, colorScheme })
  await enterNewShell(context)
  return { context, page: await context.newPage() }
}

const choose = async (page: Page, appearance: 'Light' | 'Dark' | 'System') => {
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/user') && r.request().method() === 'POST')
  await (await openAccountMenu(page)).getByRole('menuitemradio', { name: appearance }).click()
  expect((await saved).ok(), `storing "${appearance}" for the account`).toBe(true)
}

const accountValue = async (page: Page) => (await (await page.request.get('/api/user')).json()).dark_mode

test.beforeEach(({ page }) => enterNewShell(page.context()))

test('the slash key focuses the search, except where text is entered', async ({ page }) => {
  await gotoRouteReady(page, '/#/settings/account', ROUTE_ROOT.settingsAccount)
  await page.keyboard.press('/')
  await expect(searchField(page)).toBeFocused()
  await expect(searchField(page)).toHaveValue('')
  await page.keyboard.type('a/b')
  await expect(searchField(page), 'in the field it is a character').toHaveValue('a/b')

  const password = page.locator('#account-current-pass')
  await password.click()
  await page.keyboard.type('1/2')
  await expect(password).toBeFocused()
  await expect(password).toHaveValue('1/2')

  await openAbout(page)
  await page.keyboard.press('/')
  await expect(searchField(page), 'a dialog keeps the focus').not.toBeFocused()
})

test('the bar and the document list show one search text', async ({ page }) => {
  await gotoDocumentList(page)
  await searchField(page).fill('first')
  await expect(listSearch(page)).toHaveValue('first')
  await expect(page).toHaveURL(/\?search=first$/)
  await listSearch(page).fill('second')
  await expect(searchField(page)).toHaveValue('second')
})

test('Enter on another screen searches afresh for exactly the text typed', async ({ page, cleanup }) => {
  const word = unique('topbar')
  const tagged = await page.request.put('/api/tag', { form: { name: uniqueTag('tb'), color: '#2aabd2' } })
  await expectResponseOk(tagged, 'create the tag')
  const tagId = (await tagged.json()).id
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))
  const created = await page.request.put('/api/document', { form: { title: word, language: 'eng' } })
  await expectResponseOk(created, 'create the document')
  const { id } = await created.json()
  cleanup.defer('purge the document', () => deleteDocApi(page.request, id))

  await gotoRouteReady(page, `/#/document?tags=${tagId}&search=unrelated`, ROUTE_ROOT.documentList)
  await gotoRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  await searchField(page).fill(word)
  // At once: the search must not wait for, or use, the text of a moment ago.
  await searchField(page).press('Enter')
  await expectRouteReady(page, `/#/document?search=${word}`, ROUTE_ROOT.documentList)
  await expect(page.locator(ROUTE_ROOT.documentList).getByText(word).first()).toBeVisible()
})

test('a user and a guest can both start a new document from the bar', async ({ page, browser, cleanup }) => {
  await gotoDocumentList(page)
  await expect((await openNav(page)).getByLabel('Add document'), 'the panel has no second one').toHaveCount(0)
  await closeNav(page)
  await page.locator('.top-bar').getByRole('link', { name: 'Add document' }).click()
  await expectRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)

  const app = await (await page.request.get('/api/app')).json()
  test.skip(!app.guest_login, 'this instance has no guest account')
  const { context, page: guest } = await openDevice(browser, 'light')
  cleanup.defer('close the guest', () => context.close())
  await expectResponseOk(await context.request.post('/api/user/login', { form: { username: 'guest' } }), 'guest sign-in')
  await gotoDocumentList(guest)
  await expect(guest.locator('.top-bar').getByRole('link', { name: 'Add document' })).toBeVisible()
  // The guest account belongs to everybody, so its appearance stays on the device.
  const writes: string[] = []
  guest.on('request', (r) => {
    if (r.method() === 'POST') writes.push(r.url())
  })
  await (await openAccountMenu(guest)).getByRole('menuitemradio', { name: 'Dark' }).click()
  await expect(html(guest)).toHaveClass(/dark-mode/)
  await guest.reload()
  await expectShell(guest)
  await expect(html(guest)).toHaveClass(/dark-mode/)
  expect(writes).toEqual([])
})

test('the account menu works with the keyboard alone', async ({ page }) => {
  await gotoDocumentList(page)
  const button = accountButton(page)
  await expect(button).toHaveAccessibleName('Account menu: admin')
  await button.focus()
  await page.keyboard.press('Enter')
  const menu = page.getByRole('menu')
  await expect(menu).toBeFocused()
  const entry = menu.getByRole('menuitem', { name: 'About' })
  await expect(entry.locator('a'), 'an entry is no plain link').toHaveCSS('color', await styleOf(menu, 'color'))
  await expect(button).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()
  await expect(button).toBeFocused()
  await expect(button).toHaveAttribute('aria-expanded', 'false')

  await page.keyboard.press('Enter')
  await expect(menu).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expectRouteReady(page, '/#/settings/api-keys', ROUTE_ROOT.settingsApiKeys)
})

test('system clears the device and the account, and other devices follow', async ({ page, browser, cleanup }) => {
  // Three devices with a sign-in each.
  test.slow()
  const username = await seedUser(page)
  cleanup.defer('delete the user', () => deleteUserApi(page.request, username))

  const first = await openDevice(browser, 'dark')
  cleanup.defer('close the first device', () => first.context.close())
  await login(first.page, username, PASSWORD)
  await expect(html(first.page), 'nothing chosen: as the system').toHaveClass(/dark-mode/)
  await choose(first.page, 'Light')
  await expect(html(first.page)).not.toHaveClass(/dark-mode/)
  expect(await accountValue(first.page)).toBe(false)

  await choose(first.page, 'System')
  await expect(html(first.page)).toHaveClass(/dark-mode/)
  expect(await first.page.evaluate(() => localStorage.getItem('teedy-dark-mode'))).toBeNull()
  expect(await accountValue(first.page)).toBeUndefined()

  await first.page.emulateMedia({ colorScheme: 'light' })
  await expect(html(first.page), 'the system changes while the app runs').not.toHaveClass(/dark-mode/)
  await first.page.emulateMedia({ colorScheme: 'dark' })
  await expect(html(first.page)).toHaveClass(/dark-mode/)

  await signOut(first.page)
  await expectRouteReady(first.page, '/#/login?local=1', ROUTE_ROOT.login)
  await expect(html(first.page), 'the public screens do not follow the system').not.toHaveClass(/dark-mode/)
  await login(first.page, username, PASSWORD)
  await expect(html(first.page)).toHaveClass(/dark-mode/)

  const second = await openDevice(browser, 'dark')
  cleanup.defer('close the second device', () => second.context.close())
  await login(second.page, username, PASSWORD)
  await expect(html(second.page), 'a device without a choice of its own').toHaveClass(/dark-mode/)
  await expect((await openAccountMenu(second.page)).getByRole('menuitemradio', { name: 'System' })).toBeChecked()

  const third = await openDevice(browser, 'dark')
  cleanup.defer('close the third device', () => third.context.close())
  await third.context.addInitScript(() => localStorage.setItem('teedy-dark-mode', 'false'))
  await login(third.page, username, PASSWORD)
  await expect(html(third.page), 'a device keeps its own choice').not.toHaveClass(/dark-mode/)
})

test('a session from an identity provider is ended there as well', async ({ page, browser, cleanup }) => {
  const username = await seedUser(page)
  cleanup.defer('delete the user', () => deleteUserApi(page.request, username))
  const device = await openDevice(browser, 'light')
  cleanup.defer('close the device', () => device.context.close())
  await login(device.page, username, PASSWORD)

  const PROVIDER = 'https://provider.example/end-session'
  await device.page.route('**/api/user/logout', async (route) => {
    // The real sign-out, answered as for a session that came from a provider.
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), logout_url: PROVIDER } })
  })
  await device.page.route(PROVIDER, (route) => route.fulfill({ contentType: 'text/html', body: 'signed out there' }))
  await signOut(device.page)
  await expect(device.page).toHaveURL(PROVIDER)
  expect((await (await device.context.request.get('/api/user')).json()).anonymous).toBe(true)
})

test('brand colour, bar colour and stylesheet outlast a change of theme and appearance', async ({
  page,
  browser,
  cleanup,
}) => {
  const username = await seedUser(page)
  cleanup.defer('delete the user', () => deleteUserApi(page.request, username))
  cleanup.defer('reset the branding', async () => {
    await expectResponseOk(
      await page.request.post('/api/theme', { form: { color: '', main_color: '', css: '' } }),
      'reset the branding',
    )
  })
  await expectResponseOk(
    await page.request.post('/api/theme', {
      form: { color: '#334455', main_color: '#ff5722', css: '.top-bar { outline-color: rgb(1, 2, 3); }' },
    }),
    'set the branding',
  )
  const device = await openDevice(browser, 'light')
  cleanup.defer('close the device', () => device.context.close())
  await login(device.page, username, PASSWORD)
  const bar = device.page.locator('.top-bar')
  const root = html(device.page)

  const expectBranded = async (state: string) => {
    await expect.poll(() => styleOf(root, '--p-primary-500'), state).toBe('#ff5722')
    await expect.poll(() => styleOf(bar, 'outline-color'), state).toBe('rgb(1, 2, 3)')
    const barColour = await styleOf(bar, 'background-color')
    const configured = await bar.evaluate((el) => {
      const probe = document.createElement('span')
      probe.style.backgroundColor = 'var(--teedy-navbar-bg)'
      el.append(probe)
      const { backgroundColor } = getComputedStyle(probe)
      probe.remove()
      return backgroundColor
    })
    expect(configured, state).not.toBe('rgba(0, 0, 0, 0)')
    expect(barColour, state).toBe(configured)
    return barColour
  }

  const light = await expectBranded('at first')
  expect(light).toBe('rgb(51, 68, 85)')
  await choose(device.page, 'Dark')
  const dark = await expectBranded('dark')
  expect(dark, 'the darker variant').not.toBe(light)
  await gotoRouteReady(device.page, '/#/settings/account', ROUTE_ROOT.settingsAccount)
  await expect(device.page.locator('#account-theme'), 'the family of the new shell').toContainText('Aura')
  await device.page.locator('#account-theme').click()
  await device.page.getByRole('option', { name: 'Nora', exact: true }).click()
  await expect(device.page.getByText('Theme switched to Nora')).toBeVisible()
  expect(await expectBranded('another family')).toBe(dark)
  await choose(device.page, 'Light')
  expect(await expectBranded('light again')).toBe(light)
  await device.page.reload()
  await expectShell(device.page)
  expect(await expectBranded('after a reload')).toBe(light)
})

test('the theme of the new shell ends with it: the login screen looks the same in both', async ({ browser, cleanup }) => {
  const look = (page: Page) =>
    page.evaluate(async () => {
      // The field has the focus when the screen opens, and its border fades.
      ;(document.activeElement as HTMLElement | null)?.blur()
      await Promise.all(document.getAnimations().map((fade) => fade.finished.catch(() => undefined)))
      const style = getComputedStyle(document.documentElement)
      const form = getComputedStyle(document.querySelector('#login-user')!)
      return [
        ...['--p-form-field-padding-y', '--p-focus-ring-width', '--p-button-padding-x', '--p-card-shadow'].map((token) =>
          style.getPropertyValue(token),
        ),
        ...['padding', 'border', 'borderRadius', 'fontSize'].map((name) => form[name as 'padding']),
      ]
    })
  const usual = await browser.newContext({ storageState: SIGNED_OUT })
  cleanup.defer('close the usual browser', () => usual.close())
  await usual.addInitScript(() => localStorage.removeItem('teedy-shell'))
  const reference = await usual.newPage()
  await gotoRouteReady(reference, '/#/login', ROUTE_ROOT.login)
  const expected = await look(reference)

  const device = await openDevice(browser, 'light')
  cleanup.defer('close the device', () => device.context.close())
  await gotoRouteReady(device.page, '/#/login', ROUTE_ROOT.login)
  expect(await look(device.page), 'before signing in').toEqual(expected)
  const ring = await styleOf(html(device.page), '--p-focus-ring-width')
  await login(device.page, 'admin', 'admin')
  await expect.poll(() => styleOf(html(device.page), '--p-focus-ring-width'), 'inside, it is another theme').not.toBe(ring)
  await signOut(device.page)
  await expectRouteReady(device.page, '/#/login?local=1', ROUTE_ROOT.login)
  expect(await look(device.page), 'after signing out').toEqual(expected)
})

test('a tag badge has black text where white would be hard to read', async ({ page, cleanup }) => {
  const name = uniqueTag('tb')
  const tagged = await page.request.put('/api/tag', { form: { name, color: '#2aabd2' } })
  await expectResponseOk(tagged, 'create the tag')
  const tagId = (await tagged.json()).id
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))
  const created = await page.request.put('/api/document', {
    form: { title: unique('topbar-tag'), language: 'eng', tags: tagId },
  })
  await expectResponseOk(created, 'create the document')
  const { id } = await created.json()
  cleanup.defer('purge the document', () => deleteDocApi(page.request, id))
  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await expect(page.locator('.teedy-tag', { hasText: name }).first()).toHaveCSS('color', 'rgb(0, 0, 0)')
})

test('a long name leaves every control of the bar in reach', async ({ page, browser, cleanup }) => {
  const username = await seedUser(page, `averylongname${unique('tb')}`)
  cleanup.defer('delete the user', () => deleteUserApi(page.request, username))
  const device = await openDevice(browser, 'light')
  cleanup.defer('close the device', () => device.context.close())
  await device.page.setViewportSize(page.viewportSize()!)
  await login(device.page, username, PASSWORD)

  const controls: Record<string, Locator> = {
    search: searchField(device.page),
    add: device.page.locator('.top-bar').getByRole('link', { name: 'Add document' }),
    account: accountButton(device.page),
    ...(isMobileViewport(device.page) ? { menu: menuButton(device.page) } : {}),
  }
  const boxes = await Promise.all(
    Object.entries(controls).map(async ([name, control]) => {
      await expect(control, name).toBeVisible()
      return { name, ...(await control.boundingBox())! }
    }),
  )
  const right = device.page.viewportSize()!.width
  for (const box of boxes) {
    expect(box.width, `${box.name} is large enough to hit`).toBeGreaterThanOrEqual(24)
    expect(box.x, `${box.name} starts on screen`).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, `${box.name} ends on screen`).toBeLessThanOrEqual(right)
    for (const other of boxes) {
      if (other === box) continue
      const apart = box.x + box.width <= other.x || other.x + other.width <= box.x
      expect(apart, `${box.name} and ${other.name} are side by side`).toBe(true)
    }
  }
  // The name is in the bar or, where that has no room for it, in the menu.
  await expect((await openAccountMenu(device.page)).page().getByText(username).locator('visible=true').first()).toBeVisible()
})
