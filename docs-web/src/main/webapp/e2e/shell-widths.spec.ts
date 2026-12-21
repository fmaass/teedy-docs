import { test, expect, type Locator, type Page } from './fixtures'
import {
  accountButton,
  addDocumentLink,
  deleteDocApi,
  deleteTagApi,
  deleteUserApi,
  enableGuestLogin,
  expectPanelLinks,
  expectResponseOk,
  expectRouteReady,
  expectShell,
  fillDescription,
  gotoDocumentList,
  gotoRouteReady,
  login,
  menuButton,
  navDrawer,
  openAbout,
  openAccountMenu,
  openNav,
  ROUTE_ROOT,
  SHELL_PARTS,
  toggleTagFilter,
  unique,
  uniqueTag,
} from './helpers'
import { SHELL } from './shell'

// The new shell from a desktop window to a phone: the whole panel, a rail of icons, or a bar at the bottom.
// Every test sets the width itself, so the two projects differ only in touch and pixel density.
test.skip(SHELL !== 'new', 'the old shell has another navigation and another limit')

const RAIL = '.shell-rail'
const BAR = '.shell-bottom-bar'
const PASSWORD = 'WidthsPass123'
const HEIGHT = 800

const WIDTHS = [
  [1280, SHELL_PARTS.sidePanel],
  [1024, SHELL_PARTS.sidePanel],
  [1023, RAIL],
  [800, RAIL],
  [640, RAIL],
  [639, BAR],
  [393, BAR],
] as const

const PLACES = [
  ['Documents', '/#/document', ROUTE_ROOT.documentList],
  ['Manage tags', '/#/tag', ROUTE_ROOT.tagList],
  ['Trash', '/#/document/trash', ROUTE_ROOT.documentTrash],
  ['Activity history', '/#/history', ROUTE_ROOT.history],
  ['Settings', '/#/settings', ROUTE_ROOT.settingsHub],
] as const

const PERSONAL = [
  ['User account', 'account', ROUTE_ROOT.settingsAccount],
  ['API Keys', 'api-keys', ROUTE_ROOT.settingsApiKeys],
] as const

const ADMINISTRATION = [
  ['Users', 'users', ROUTE_ROOT.settingsUsers],
  ['Groups', 'groups', ROUTE_ROOT.settingsGroups],
  ['LDAP authentication', 'ldap', ROUTE_ROOT.settingsLdap],
  ['OIDC authentication', 'oidc', ROUTE_ROOT.settingsOidc],
  ['Document types', 'document-types', ROUTE_ROOT.settingsDocumentTypes],
  ['Custom metadata', 'metadata', ROUTE_ROOT.settingsMetadata],
  ['Vocabularies', 'vocabulary', ROUTE_ROOT.settingsVocabulary],
  ['Auto-tagging rules', 'tag-rules', ROUTE_ROOT.settingsTagRules],
  ['Workflows', 'workflow', ROUTE_ROOT.settingsWorkflow],
  ['Mail import', 'inbox', ROUTE_ROOT.settingsInbox],
  ['Webhooks', 'webhooks', ROUTE_ROOT.settingsWebhooks],
  ['Configuration', 'config', ROUTE_ROOT.settingsConfig],
  ['Branding', 'branding', ROUTE_ROOT.settingsBranding],
  ['Statistics', 'stats', ROUTE_ROOT.settingsStats],
  ['Monitoring', 'monitoring', '.monitoring-settings'],
] as const

const searchField = (page: Page) => page.locator('.top-bar').getByRole('searchbox', { name: 'Search documents' })

async function resizeTo(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: HEIGHT })
  const chrome = WIDTHS.find(([limit]) => limit <= width)?.[1] ?? BAR
  await expect(page.locator(chrome), `the navigation at ${width}px`).toBeVisible()
}

/** Only the navigation of this width, with the one way to add a document and the one search field. */
async function expectChrome(page: Page, expected: string): Promise<void> {
  for (const chrome of [SHELL_PARTS.sidePanel, RAIL, BAR]) {
    await expect(page.locator(chrome), chrome).toHaveCount(chrome === expected ? 1 : 0)
  }
  await expect(addDocumentLink(page)).toHaveCount(1)
  await expect(addDocumentLink(page)).toBeVisible()
  await expect(page.locator('.top-bar').getByRole('searchbox')).toHaveCount(1)
}

/** Follows a link of the whole navigation. The next look at it must not find a drawer that is on its way out. */
async function chooseInNavigation(page: Page, link: (nav: Locator) => Locator): Promise<void> {
  await link(await openNav(page)).click()
  await expect(navDrawer(page)).toBeHidden()
}

/** Follows a main place the shortest way this width offers. */
async function follow(page: Page, chrome: string, name: string): Promise<void> {
  const direct = page.locator(chrome).getByRole('link', { name, exact: true })
  if (chrome !== BAR || name === 'Documents') return direct.click()
  await expect(direct, 'the bar has no room for it').toHaveCount(0)
  await chooseInNavigation(page, (nav) => nav.getByRole('link', { name, exact: true }))
}

async function walk(page: Page, chrome: string, settings: readonly (readonly [string, string, string])[]): Promise<void> {
  // Without a filter, because Documents would lead back to the one that was set.
  await chooseInNavigation(page, (nav) => nav.locator(SHELL_PARTS.brand))
  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  for (const [name, address, root] of PLACES) {
    await follow(page, chrome, name)
    await expectRouteReady(page, address, root)
  }
  const entries = page.locator(`${ROUTE_ROOT.settingsHub} .hub-entry-title`)
  // About opens a dialog, so there is no address to follow; settings-areas.spec.ts opens it.
  const dialogs = settings.length > PERSONAL.length ? ['About'] : []
  await expect(entries, 'the settings this account may open').toHaveText([...settings.map(([name]) => name), ...dialogs])
  for (const [name, path, root] of settings) {
    await page.locator('.hub-entry').filter({ has: page.getByText(name, { exact: true }) }).click()
    await expectRouteReady(page, `/#/settings/${path}`, root)
    await follow(page, chrome, 'Settings')
    await expectRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  }

  for (const [entry, path, root] of PERSONAL) {
    await (await openAccountMenu(page)).getByRole('menuitem', { name: entry, exact: true }).click()
    await expectRouteReady(page, `/#/settings/${path}`, root)
  }
  const menu = await openAccountMenu(page)
  for (const appearance of ['Light', 'Dark', 'System']) {
    await expect(menu.getByRole('menuitemradio', { name: appearance })).toBeVisible()
  }
  for (const entry of ['About', 'Logout']) await expect(menu.getByRole('menuitem', { name: entry })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toBeHidden()

  await addDocumentLink(page).click()
  await expectRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  if (chrome === BAR) await page.locator(BAR).getByRole('button', { name: 'Search', exact: true }).click()
  else await searchField(page).click()
  await expect(searchField(page)).toBeFocused()
  const word = unique('widthsword')
  await page.keyboard.type(word)
  await page.keyboard.press('Enter')
  await expectRouteReady(page, `/#/document?search=${word}`, ROUTE_ROOT.documentList)
}

async function seedTag(page: Page, name: string): Promise<string> {
  const res = await page.request.put('/api/tag', { form: { name, color: '#3399cc' } })
  await expectResponseOk(res, 'create the tag')
  return (await res.json()).id
}

async function seedDocument(page: Page, title: string): Promise<string> {
  const res = await page.request.put('/api/document', { form: { title, language: 'eng' } })
  await expectResponseOk(res, 'create the document')
  return (await res.json()).id
}

for (const [width, chrome] of WIDTHS) {
  test(`at ${width}px an administrator reaches every place`, async ({ page, cleanup }) => {
    // Every settings screen loads once.
    test.slow()
    const tag = uniqueTag('widths')
    const tagId = await seedTag(page, tag)
    cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))
    const filter = unique('widths-filter')
    const word = unique('widthsfilter')
    const saved = await page.request.put('/api/savedfilter', { form: { name: filter, query: `search=${word}` } })
    await expectResponseOk(saved, 'save the filter')
    const filterId = (await saved.json()).id as string
    cleanup.defer('delete the saved filter', async () => {
      await expectResponseOk(await page.request.delete(`/api/savedfilter/${filterId}`), 'delete the saved filter')
    })
    // Links of the instance are global, so they are only put into the answer this page gets.
    await page.route(/\/api\/app$/, async (route) => {
      const response = await route.fetch()
      const footer_links = [{ label: 'Widths imprint', url: 'https://example.com/imprint' }]
      await route.fulfill({ response, json: { ...(await response.json()), footer_links } })
    })

    await page.setViewportSize({ width, height: HEIGHT })
    await gotoDocumentList(page)
    await expectShell(page)
    await expectChrome(page, chrome)
    await walk(page, chrome, [...PERSONAL, ...ADMINISTRATION])

    // What no icon can stand for is in the panel or in the drawer.
    await chooseInNavigation(page, (nav) => nav.getByRole('link', { name: filter, exact: true }))
    await expectRouteReady(page, `/#/document?search=${word}&filter=${filterId}`, ROUTE_ROOT.documentList)
    await chooseInNavigation(page, (nav) => nav.locator(SHELL_PARTS.brand))
    await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
    await toggleTagFilter(page, tag)
    await expect(page).toHaveURL(new RegExp(`tags=${tagId}$`))
    const nav = await openNav(page)
    for (const control of ['Tree', 'Facets', 'AND', 'OR']) {
      await expect(nav.getByRole('button', { name: control, exact: true })).toBeVisible()
    }
    await expect(nav.getByRole('link', { name: 'Widths imprint' })).toHaveAttribute('href', 'https://example.com/imprint')
  })
}

for (const account of ['user', 'guest'] as const) {
  test(`at every width a ${account} reaches the places of that account and no others`, async ({ page, browser, cleanup }) => {
    test.slow()
    if (account === 'guest') await enableGuestLogin(page.request, cleanup)
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    cleanup.defer('close the other browser', () => context.close())
    const other = await context.newPage()
    if (account === 'guest') {
      await expectResponseOk(await context.request.post('/api/user/login', { form: { username: 'guest' } }), 'guest sign-in')
      await gotoDocumentList(other)
    } else {
      const username = unique('widths').replace(/[^a-z0-9]/gi, '').toLowerCase()
      const created = await page.request.put('/api/user', {
        form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
      })
      await expectResponseOk(created, 'create the user')
      cleanup.defer('delete the user', () => deleteUserApi(page.request, username))
      await login(other, username, PASSWORD)
    }
    await expectShell(other)
    for (const [width, chrome] of WIDTHS) {
      await resizeTo(other, width)
      await expectChrome(other, chrome)
      await walk(other, chrome, PERSONAL)
      await gotoRouteReady(other, '/#/settings', ROUTE_ROOT.settingsHub)
      await expectPanelLinks(other, 'personal')
    }
  })
}

test('on a phone a document is added to a list that has some already', async ({ page, cleanup }) => {
  const before = unique('widths-before')
  const beforeId = await seedDocument(page, before)
  cleanup.defer('purge the first document', () => deleteDocApi(page.request, beforeId))
  await page.setViewportSize({ width: 393, height: HEIGHT })
  await gotoDocumentList(page)
  await expectShell(page)
  const list = page.locator(ROUTE_ROOT.documentList)
  await expect(list.getByText(before, { exact: true })).toBeVisible()

  const add = page.locator(BAR).getByRole('link', { name: 'Add document', exact: true })
  await expect(add).toBeInViewport({ ratio: 1 })
  await add.click()
  await expectRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  const title = unique('widths-added')
  await page.locator('#edit-title').fill(title)
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page).toHaveURL(/#\/document\/view\//)
  const id = page.url().split('/document/view/')[1].split(/[/?#]/)[0]
  cleanup.defer('purge the added document', () => deleteDocApi(page.request, id))
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  expect((await (await page.request.get(`/api/document/${id}`)).json()).title).toBe(title)

  await page.locator(BAR).getByRole('link', { name: 'Documents', exact: true }).click()
  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  await expect(list.getByText(title, { exact: true })).toBeVisible()
  await expect(list.getByText(before, { exact: true })).toBeVisible()
})

test('a change of the width keeps a form with its queued file, and the text in the search', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: HEIGHT })
  await gotoRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await expectShell(page)
  await fillDescription(page, 'Half a description')
  await page.locator('.p-fileupload-advanced input[type="file"]').setInputFiles({
    name: 'queued.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('queued'),
  })
  await searchField(page).fill('half a search')
  await page.locator('#edit-title').fill('Half a title')
  const url = page.url()
  for (const width of [1023, 640, 639, 393, 800, 1024]) {
    await resizeTo(page, width)
    await expect(page.locator('#edit-title')).toHaveValue('Half a title')
    await expect(page.locator('#edit-title'), 'typing can go on').toBeFocused()
    await expect(page.locator('#edit-desc .ql-editor')).toHaveText('Half a description')
    await expect(page.locator(ROUTE_ROOT.documentEdit).getByText('queued.txt').first()).toBeVisible()
    await expect(searchField(page)).toHaveValue('half a search')
    expect(page.url()).toBe(url)
  }
})

test('a change of the width keeps the filter, the search in the tags and the place of the focus', async ({ page, cleanup }) => {
  const tag = uniqueTag('widths')
  const tagId = await seedTag(page, tag)
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))
  await page.setViewportSize({ width: 1280, height: HEIGHT })
  await gotoRouteReady(page, `/#/document?tags=${tagId}`, ROUTE_ROOT.documentList)
  await expectShell(page)
  const filterBox = page.locator('[data-shell] .tag-tree, .mobile-panel-drawer .tag-tree').getByRole('textbox', { name: 'Filter tags' })
  await filterBox.fill(tag)
  await expect(filterBox).toBeFocused()

  await resizeTo(page, 800)
  await expect(page.locator('#main-content'), 'the rail has no tags').toBeFocused()
  await menuButton(page).focus()
  await page.keyboard.press('Enter')
  await expect(filterBox).toHaveValue(tag)
  await expect(navDrawer(page).getByRole('button', { name: tag })).toHaveAttribute('aria-pressed', 'true')
  await filterBox.focus()
  await resizeTo(page, 393)
  await expect(navDrawer(page), 'the drawer stays open').toBeVisible()
  await expect(filterBox).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(navDrawer(page)).toBeHidden()
  await expect(menuButton(page), 'the button that opened it is gone, this one took its place').toBeFocused()

  await page.keyboard.press('Enter')
  await expect(navDrawer(page)).toBeVisible()
  await filterBox.focus()
  await resizeTo(page, 1024)
  await expect(navDrawer(page), 'the panel makes it superfluous').toHaveCount(0)
  await expect(page.locator(SHELL_PARTS.sidePanel).getByRole('textbox', { name: 'Filter tags' })).toBeFocused()
  await expect(filterBox).toHaveValue(tag)
  await expect(page).toHaveURL(new RegExp(`tags=${tagId}$`))

  const history = (chrome: string) => page.locator(chrome).getByRole('link', { name: 'Activity history', exact: true })
  await history(SHELL_PARTS.sidePanel).focus()
  await resizeTo(page, 1023)
  await expect(history(RAIL)).toBeFocused()
  await resizeTo(page, 1280)
  await expect(history(SHELL_PARTS.sidePanel)).toBeFocused()
})

test('the focus comes back to the account button when a change of the width closes its menu', async ({ page, hasTouch }) => {
  test.skip(!!hasTouch, 'on a touch screen the menu stays open')
  for (const width of [1270, 800, 393]) {
    await page.setViewportSize({ width: 1280, height: HEIGHT })
    await gotoDocumentList(page)
    await expectShell(page)
    const menu = await openAccountMenu(page)
    await expect(menu).toBeFocused()
    await resizeTo(page, width)
    await expect(menu).toBeHidden()
    await expect(accountButton(page), `at ${width}px`).toBeFocused()
  }

  await page.setViewportSize({ width: 1280, height: HEIGHT })
  await openAbout(page)
  const dialog = page.getByRole('dialog')
  const focusInside = () => dialog.evaluate((el) => el.contains(document.activeElement))
  await expect.poll(focusInside).toBe(true)
  await resizeTo(page, 800)
  expect(await focusInside(), 'an open dialog keeps it').toBe(true)
})

/** What a finger would hit in the middle of each item of the bar: `null` when something else is on top. */
const hitsInBar = (page: Page) =>
  page.locator(`${BAR} [data-control]`).evaluateAll((items) =>
    items.map((item) => {
      const { x, y, width, height } = item.getBoundingClientRect()
      const hit = document.elementFromPoint(x + width / 2, y + height / 2)
      return hit && item.contains(hit) ? (item as HTMLElement).dataset.control! : null
    }),
  )

async function expectReachable(control: Locator, name: string): Promise<void> {
  await control.scrollIntoViewIfNeeded()
  await expect(control, name).toBeInViewport({ ratio: 1 })
  // Without `force`, this fails when anything else would receive the click.
  await control.click({ trial: true })
}

test('the bar is below the screen, hides nothing of it, and is covered by what opens on top', async ({ page, cleanup }) => {
  const id = await seedDocument(page, unique('widths-covered'))
  cleanup.defer('purge the document', () => deleteDocApi(page.request, id))
  await page.setViewportSize({ width: 393, height: 600 })
  await gotoDocumentList(page)
  await expectShell(page)
  const ALL = ['documents', 'search', 'document-add', 'menu']
  expect(await hitsInBar(page)).toEqual(ALL)
  const bar = (await page.locator(BAR).boundingBox())!
  const content = (await page.locator(SHELL_PARTS.scroller).boundingBox())!
  expect(content.y + content.height).toBeLessThanOrEqual(bar.y + 0.5)
  expect(bar.y + bar.height).toBeCloseTo(600, 0)
  expect(bar.width).toBeCloseTo(393, 0)
  const items = await page.locator(`${BAR} [data-control]`).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))
  for (const box of items) {
    expect(box.width, 'wide enough for a finger').toBeGreaterThanOrEqual(44)
    expect(box.height, 'high enough for a finger').toBeGreaterThanOrEqual(44)
  }
  // The table is wider than a phone and scrolls sideways, so a whole row never fits: its height has to.
  const lastRow = page.locator(ROUTE_ROOT.documentList).getByRole('row').last()
  const lastTitle = lastRow.locator('.doc-title')
  await expect(lastTitle, 'the documents are in the list').toBeVisible()
  // The password warning above the list unfolds when the page opens and would push the row back under the
  // bar. Endless animations (spinners) never finish and are not waited for.
  await page.locator(SHELL_PARTS.scroller).evaluate(async (el) => {
    await Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime as number))
        .map((animation) => animation.finished.catch(() => undefined)),
    )
    el.scrollTo(0, el.scrollHeight)
  })
  await lastTitle.scrollIntoViewIfNeeded()
  const row = (await lastRow.boundingBox())!
  expect(row.y, 'the last row starts below the top bar').toBeGreaterThanOrEqual(content.y - 0.5)
  expect(row.y + row.height, 'and ends above the bar').toBeLessThanOrEqual(bar.y + 0.5)
  await lastTitle.click({ trial: true })

  await page.locator(BAR).getByRole('button', { name: 'More', exact: true }).click()
  await expect(navDrawer(page)).toBeVisible()
  expect(await hitsInBar(page), 'the drawer covers it').toEqual(ALL.map(() => null))
  await page.keyboard.press('Escape')
  await expect(navDrawer(page)).toBeHidden()
  await openAbout(page)
  expect(await hitsInBar(page), 'a dialog covers it').toEqual(ALL.map(() => null))
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeHidden()

  // The one panel that leaves the page beside it usable.
  await gotoRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await expectReachable(page.getByRole('button', { name: 'Save' }), 'saving the document')
  const name = uniqueTag('widths-new')
  const tagSearch = page.locator('input.tp-filter-input')
  await page.locator('#edit-tags').click()
  await tagSearch.fill(name)
  await page.locator('.tp-create-row').click()
  const panel = page.locator('.tag-create-panel')
  await expect(panel).toBeVisible()
  for (const action of ['Cancel', 'Save']) {
    await expectReachable(panel.getByRole('button', { name: action, exact: true }), `${action} in the new tag`)
  }
})

test('every control has its name and can be used at the narrowest width', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 560 })
  await gotoDocumentList(page)
  await expectShell(page)
  expect(await hitsInBar(page)).toEqual(['documents', 'search', 'document-add', 'menu'])
  const labels = page.locator(`${BAR} .bar-label`)
  await expect(labels).toHaveText(['Documents', 'Search', 'Add', 'More'])
  for (const label of await labels.all()) {
    expect(await label.evaluate((el) => el.scrollWidth - el.clientWidth), 'no label is cut off').toBeLessThanOrEqual(0)
  }
  await expect(accountButton(page)).toBeInViewport({ ratio: 1 })
  await expect(searchField(page)).toBeInViewport({ ratio: 1 })
})
