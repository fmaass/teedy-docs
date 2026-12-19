import type { Request } from '@playwright/test'
import { test, expect, type Page } from './fixtures'
import {
  closeNav,
  deleteTagApi,
  deleteUserApi,
  expectPanelLinks,
  expectRouteReady,
  gotoDocumentList,
  gotoRaw,
  gotoRouteReady,
  isMobileViewport,
  login,
  menuButton,
  navDrawer,
  openNav,
  ROUTE_ROOT,
  SHELL_PARTS,
  toggleTagFilter,
  unique,
  uniqueTag,
} from './helpers'
import { SHELL } from './shell'

// The navigation of the new shell: one list that opens at the section the user is in. The page helpers
// assert the shell in every context; on the mobile project the same list is in the drawer.
test.skip(SHELL !== 'new', 'the old shell has another navigation')

const PASSWORD = 'PanelPass123'

const current = async (page: Page) =>
  (await openNav(page)).locator('nav [aria-current]').evaluateAll((links) =>
    links.map((link) => [link.textContent!.trim(), link.getAttribute('aria-current')]),
  )

async function chooseInPanel(page: Page, name: string): Promise<void> {
  await (await openNav(page)).getByRole('link', { name, exact: true }).click()
  if (isMobileViewport(page)) await expect(navDrawer(page), 'the drawer makes way for the screen').toBeHidden()
}

test('an administrator and an ordinary user get their fixed lists, also on a direct link', async ({
  page,
  browser,
  cleanup,
}) => {
  await gotoDocumentList(page)
  await expectPanelLinks(page, 'closed')
  await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
  await page.reload()
  await expectRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
  await expectPanelLinks(page, 'all')
  expect(await current(page)).toEqual([['Settings', 'true'], ['Users', 'page']])
  await closeNav(page)

  const username = unique('panel').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const created = await page.request.put('/api/user', {
    form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
  })
  expect(created.ok(), 'seeding the user').toBe(true)
  cleanup.defer('delete the user', () => deleteUserApi(page.request, username))
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the user', () => context.close())
  const userPage = await context.newPage()
  await login(userPage, username, PASSWORD)
  await gotoRouteReady(userPage, '/#/settings/account', ROUTE_ROOT.settingsAccount)
  await expectPanelLinks(userPage, 'personal')
  // raw: the router sends this account away from an administrator address.
  await gotoRaw(userPage, '/#/settings/monitoring')
  await expectRouteReady(userPage, '/#/document', ROUTE_ROOT.documentList)
  await expectPanelLinks(userPage, 'closed')
})

test('the settings open where the user is, follow the back button and give the filter back', async ({ page, cleanup }) => {
  const name = uniqueTag('panel')
  const res = await page.request.put('/api/tag', { form: { name, color: '#3399cc' } })
  expect(res.ok()).toBe(true)
  const tagId = (await res.json()).id as string
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))
  await gotoDocumentList(page)
  await toggleTagFilter(page, name)
  await expect(page).toHaveURL(new RegExp(`tags=${tagId}$`))

  await chooseInPanel(page, 'Settings')
  await expectRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  await chooseInPanel(page, 'User account')
  await expectRouteReady(page, '/#/settings/account', ROUTE_ROOT.settingsAccount)
  expect(await current(page)).toEqual([['Settings', 'true'], ['User account', 'page']])
  await closeNav(page)
  await page.goBack()
  await expectRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  expect(await current(page)).toEqual([['Settings', 'page']])
  await closeNav(page)

  // The tags have their own entry, and their screen the only tree.
  await chooseInPanel(page, 'Manage tags')
  await expectRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  expect(await current(page)).toEqual([['Manage tags', 'page']])
  await expect(page.locator('.tag-tree')).toHaveCount(1)
  await closeNav(page)

  await chooseInPanel(page, 'Documents')
  await expectRouteReady(page, `/#/document?tags=${tagId}`, ROUTE_ROOT.documentList)
  const node = (await openNav(page)).locator('.tag-tree').getByRole('button', { name })
  await expect(node).toHaveAttribute('aria-pressed', 'true')
})

test('a saved filter opens from any screen, and the panel offers nothing to change it', async ({ page, cleanup }) => {
  const name = unique('panel-filter')
  const word = unique('panelword')
  const res = await page.request.put('/api/savedfilter', { form: { name, query: `search=${word}` } })
  expect(res.ok()).toBe(true)
  const id = (await res.json()).id as string
  cleanup.defer('delete the saved filter', async () => {
    expect((await page.request.delete(`/api/savedfilter/${id}`)).ok()).toBe(true)
  })
  await gotoRouteReady(page, '/#/settings/account', ROUTE_ROOT.settingsAccount)
  await page.reload()
  await expectRouteReady(page, '/#/settings/account', ROUTE_ROOT.settingsAccount)
  await expect((await openNav(page)).locator('.panel-filters').getByRole('button')).toHaveCount(0)

  await chooseInPanel(page, name)
  await expectRouteReady(page, `/#/document?search=${word}&filter=${id}`, ROUTE_ROOT.documentList)
  expect(await current(page)).toEqual([['Documents', 'page'], [name, 'true']])
  await closeNav(page)
  await expect(page.getByRole('button', { name: `Saved filters: ${name}` }), 'the list knows it too').toBeVisible()
})

// The address can be right and the list still show something else, so these look at what the list asks the
// server for after it has been entered.
async function enterList(page: Page, enter: () => Promise<void>) {
  const asked: (string | null)[][] = []
  const listen = (request: Request) => {
    const url = new URL(request.url())
    if (!url.pathname.endsWith('/api/document/list')) return
    asked.push(['search', 'search[searchworkflow]', 'favorites'].map((name) => url.searchParams.get(name)))
  }
  page.on('request', listen)
  await enter()
  await expect(page.locator(ROUTE_ROOT.documentList)).toBeVisible()
  await expect.poll(() => asked.length, { message: 'the list has asked' }).toBeGreaterThan(0)
  page.off('request', listen)
  return asked
}

test('Documents leads back to the list with its search, assignment and favorites', async ({ page }) => {
  const word = unique('panelword')
  await page.clock.install()
  await gotoRouteReady(page, `/#/document?search=${word}`, ROUTE_ROOT.documentList)
  // The stars in the rows have names of the same kind.
  const toggles = page.locator('.wf-filter-row')
  await toggles.getByRole('button', { name: 'Assigned to me' }).click()
  await expect(page).toHaveURL(/workflow=me/)
  await toggles.getByRole('button', { name: 'Favorites' }).click()
  await expect(page).toHaveURL(/favorites=me/)
  const left = new URL(page.url()).hash

  for (const [name, address, root] of [
    ['Activity history', '/#/history', ROUTE_ROOT.history],
    ['Settings', '/#/settings', ROUTE_ROOT.settingsHub],
  ]) {
    await chooseInPanel(page, name)
    await expectRouteReady(page, address, root)
    // The same list comes from the cache for half a minute, and this is about what the server is asked.
    await page.clock.fastForward(31_000)
    const asked = await enterList(page, () => chooseInPanel(page, 'Documents'))
    expect(new URL(page.url()).hash, `back from ${name}`).toBe(left)
    for (const request of asked) expect(request, `back from ${name}`).toEqual([word, 'me', 'me'])
  }
})

test('a saved filter and the brand replace the search that was set, not only the address', async ({ page, cleanup }) => {
  const name = unique('panel-mine')
  const word = unique('panelword')
  const res = await page.request.put('/api/savedfilter', { form: { name, query: 'workflow=me' } })
  expect(res.ok()).toBe(true)
  const id = (await res.json()).id as string
  cleanup.defer('delete the saved filter', async () => {
    expect((await page.request.delete(`/api/savedfilter/${id}`)).ok()).toBe(true)
  })

  for (const { enter, hash, expected } of [
    { enter: () => chooseInPanel(page, name), hash: `#/document?workflow=me&filter=${id}`, expected: [null, 'me', null] },
    {
      enter: async () => (await openNav(page)).locator(SHELL_PARTS.brand).click(),
      hash: '#/document',
      expected: [null, null, null],
    },
  ]) {
    await gotoRouteReady(page, `/#/document?search=${word}`, ROUTE_ROOT.documentList)
    await page.reload()
    await expectRouteReady(page, `/#/document?search=${word}`, ROUTE_ROOT.documentList)
    await chooseInPanel(page, 'Settings')
    await expectRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
    const asked = await enterList(page, enter)
    expect(new URL(page.url()).hash).toBe(hash)
    for (const request of asked) expect(request).toEqual(expected)
    await expect(page.getByRole('textbox', { name: 'Search', exact: true })).toHaveValue('')
  }
})

test('back and forward show the list their address describes', async ({ page, cleanup }) => {
  const name = unique('panel-back')
  const word = unique('panelword')
  const res = await page.request.put('/api/savedfilter', { form: { name, query: `search=${word}` } })
  expect(res.ok()).toBe(true)
  const id = (await res.json()).id as string
  cleanup.defer('delete the saved filter', async () => {
    expect((await page.request.delete(`/api/savedfilter/${id}`)).ok()).toBe(true)
  })
  const settings = () => expectRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)

  await page.clock.install()
  await gotoRouteReady(page, '/#/document?workflow=me', ROUTE_ROOT.documentList)
  await page.reload()
  await expectRouteReady(page, '/#/document?workflow=me', ROUTE_ROOT.documentList)
  await chooseInPanel(page, 'Settings')
  await settings()
  await chooseInPanel(page, name)
  await expectRouteReady(page, `/#/document?search=${word}&filter=${id}`, ROUTE_ROOT.documentList)

  for (const { go, hash, expected } of [
    { go: () => page.goBack(), hash: '#/document?workflow=me', expected: [null, 'me', null] },
    { go: () => page.goForward(), hash: `#/document?search=${word}&filter=${id}`, expected: [word, null, null] },
  ]) {
    await go()
    await settings()
    // The same list comes from the cache for half a minute, and this is about what the server is asked.
    await page.clock.fastForward(31_000)
    const asked = await enterList(page, async () => void (await go()))
    expect(new URL(page.url()).hash).toBe(hash)
    for (const request of asked) expect(request).toEqual(expected)
  }
})

test('the panel is usable without a mouse', async ({ page }) => {
  await gotoDocumentList(page)
  const mobile = isMobileViewport(page)
  if (mobile) {
    const focusInside = () => navDrawer(page).evaluate((el) => el.contains(document.activeElement))
    await menuButton(page).focus()
    await page.keyboard.press('Enter')
    await expect(navDrawer(page)).toBeVisible()
    await expect.poll(focusInside).toBe(true)
    await page.keyboard.press('Escape')
    await expect(navDrawer(page)).toBeHidden()
    await expect(menuButton(page), 'the focus is back where the drawer was opened').toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(focusInside).toBe(true)
  }
  const nav = (await openNav(page)).getByRole('navigation', { name: 'Main navigation' })
  await nav.getByRole('link', { name: 'Activity history' }).focus()
  await page.keyboard.press('Tab')
  const settings = nav.getByRole('link', { name: 'Settings', exact: true })
  await expect(settings).toBeFocused()
  expect(await settings.evaluate((el) => getComputedStyle(el).outlineStyle), 'the focus can be seen').toBe('solid')
  await page.keyboard.press('Enter')
  await expectRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  if (mobile) {
    await expect(navDrawer(page)).toBeHidden()
    await expect(menuButton(page), 'and not lost with the link that was in the drawer').toBeFocused()
    return
  }
  // The focus is where it was, and the sections have opened behind it.
  await expect(settings).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(nav.getByRole('link', { name: 'User account' })).toBeFocused()
})

test('the panel is resized by mouse and keyboard and goes back on a double click', async ({ page }) => {
  test.skip(isMobileViewport(page), 'the drawer has a fixed width')
  await gotoDocumentList(page)
  const panel = page.locator(SHELL_PARTS.sidePanel)
  const handle = panel.getByRole('separator', { name: 'Resize navigation panel' })
  const width = () => panel.evaluate((el) => Math.round(el.getBoundingClientRect().width))
  expect(await width()).toBe(250)

  const box = (await handle.boundingBox())!
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 80, y, { steps: 4 })
  await page.mouse.up()
  expect(await width()).toBe(330)

  await page.reload()
  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  expect(await width(), 'this browser remembers it').toBe(330)

  await handle.focus()
  for (const [key, expected] of [['ArrowRight', 346], ['ArrowLeft', 330], ['End', 480], ['Home', 200]] as const) {
    await page.keyboard.press(key)
    expect(await width(), key).toBe(expected)
    await expect(handle).toHaveAttribute('aria-valuenow', String(expected))
  }
  // At its narrowest nothing sticks out of it.
  expect(await panel.locator(SHELL_PARTS.navMiddle).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)

  await handle.dblclick()
  expect(await width()).toBe(250)
})

test('a custom logo that cannot be loaded leaves the configured name', async ({ page }) => {
  const name = 'Contoso Archive'
  await page.route(/\/api\/theme$/, async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), name, logo_version: 7 } })
  })
  let asked = 0
  await page.route(/\/api\/theme\/image\/logo/, (route) => {
    asked++
    return route.fulfill({ status: 404 })
  })
  await gotoDocumentList(page)
  const nav = await openNav(page)
  await expect(nav.locator(SHELL_PARTS.brandName)).toHaveText(name)
  await expect.poll(() => asked).toBeGreaterThan(0)
  await expect(nav.locator(SHELL_PARTS.brandLogo)).toHaveCount(0)
})
