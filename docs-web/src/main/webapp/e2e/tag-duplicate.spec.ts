import { test, expect, type Page, type Request } from './fixtures'
import {
  unique,
  uniqueTag,
  login,
  deleteTagApi,
  deleteUserApi,
  ROUTE_ROOT,
  gotoRouteReady,
  gotoRaw,
  expectRouteReady,
} from './helpers'

// #315 — creating a tag whose name another tag already has used to pass without a word, and the
// duplicate was only noticed later. The create forms now WARN while the name is typed — never
// block — and only about tags the user can see:
//   1. A second account types the name of a tag it cannot see, on the tag management page and in
//      the document editor's create panel: no warning, the create goes through, and nothing about
//      the typed name is asked of the server (the only request carrying it is the create itself).
//   2. The same account, once the name IS one of its own tags, gets the warning in the panel,
//      and loses it again when the name moves on.
//   3. The owner of the tag types its name (other case, trailing space): the warning names the
//      tag's path, Create still creates, and there are two separate tags afterwards.

const PASSWORD = 'Password1e2e'

function accountName(prefix: string): string {
  return unique(prefix).replace(/[^a-z0-9]/gi, '').toLowerCase()
}

async function createUser(page: Page, username: string): Promise<void> {
  await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
  await page.getByRole('button', { name: 'Add user' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add user' })
  await dialog.locator('#add-user-name').fill(username)
  await dialog.locator('#add-user-email').fill(`${username}@example.com`)
  await dialog.locator('#add-user-pass').fill(PASSWORD)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByText('User created')).toBeVisible()
}

/**
 * A full page load, so the tag list is read now rather than from the SPA's 60-second cache — and,
 * before returning, that read has ANSWERED. Route readiness says the view is mounted, not that its
 * tag list arrived: a request recorder cleared before the list lands would count the page's own
 * boot read as something the typing caused, and a warning computed before it lands would be
 * computed over an empty list.
 */
async function freshGoto(p: Page, url: string, routeRoot: string): Promise<void> {
  // Through a blank page rather than a reload of the current one: the previous document's
  // requests end with it, so the one tag-list answer awaited below can only be this load's.
  // Raw on purpose: a blank page has no route to wait for.
  await gotoRaw(p, 'about:blank')
  const tagListAnswered = p.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/tag/list',
  )
  await gotoRaw(p, url)
  const response = await tagListAnswered
  expect(response.ok(), 'the page read its tag list').toBeTruthy()
  await expectRouteReady(p, url, routeRoot)
}

/** Open the document form's tag search (only if it is not already open) and type into it. */
async function typeInTagSearch(p: Page, text: string): Promise<void> {
  const search = p.locator('input.tp-filter-input')
  if (!(await search.isVisible())) {
    await p.locator('#edit-tags').click()
    await expect(search).toBeVisible()
  }
  await search.fill(text)
}

/** Every API request this page sends, as "METHOD path", with whether it mentions `needle`. */
function recordApiRequests(p: Page) {
  const seen: Array<{ call: string; mentions: (needle: string) => boolean }> = []
  p.on('request', (request: Request) => {
    const url = new URL(request.url())
    if (!url.pathname.startsWith('/api/')) return
    // Form bodies are URL-encoded; the raw text is compared too, so an undecodable body is
    // still searched rather than skipped.
    // The path is searched too: a lookup could carry the name as a path segment.
    const raw = url.pathname + ' ' + url.search + ' ' + (request.postData() ?? '')
    let text = raw
    try {
      text = decodeURIComponent(raw.replace(/\+/g, ' ')) + ' ' + raw
    } catch {
      text = raw
    }
    seen.push({
      call: `${request.method()} ${url.pathname}`,
      mentions: (needle) => text.toLowerCase().includes(needle.toLowerCase()),
    })
  })
  return {
    clear: () => (seen.length = 0),
    calls: () => seen.map((r) => r.call),
    mentioning: (needle: string) => seen.filter((r) => r.mentions(needle)).map((r) => r.call),
  }
}

/**
 * Make sure every request the page has already issued has also reached the recorder. A request
 * fired in reaction to typing (a watcher, a query) is issued before the page runs its next task;
 * the browser reports requests in the order they are issued, so once a marker request sent from
 * a later task has been seen, so has anything the typing set off.
 */
async function requestBarrier(p: Page): Promise<void> {
  const marker = `/api/app?barrier=${Date.now()}`
  await Promise.all([
    p.waitForRequest((request) => request.url().endsWith(marker)),
    p.evaluate((url) => {
      void fetch(url)
    }, marker),
  ])
}

async function tagIdByName(p: Page, name: string): Promise<string> {
  const res = await p.request.get('/api/tag/list')
  expect(res.ok(), 'read the tag list').toBeTruthy()
  const tags = (await res.json()).tags as Array<{ id: string; name: string }>
  const match = tags.find((t) => t.name === name)
  expect(match, `tag "${name}" is in the list`).toBeTruthy()
  return match!.id
}

test('creating a tag warns about a same-named tag only when the user can see it (#315)', async ({
  page,
  browser,
  cleanup,
}) => {
  // Two accounts, three create flows and two full reloads.
  test.setTimeout(120_000)

  const viewer = accountName('tdupview')
  const parentName = uniqueTag('tdupp')
  const hiddenName = uniqueTag('tdup')
  const hiddenPanelName = uniqueTag('tdupq')

  // --- Admin: an account, then a parent with a child and a second root tag, all admin-only ---
  await createUser(page, viewer)
  // Registration order is teardown order: the account goes first, which hands whatever it still
  // owns to admin, so every tag below can be deleted from the admin context afterwards.
  cleanup.defer('delete the second account', () => deleteUserApi(page.request, viewer))

  const parentRes = await page.request.put('/api/tag', { form: { name: parentName, color: '#336699' } })
  expect(parentRes.ok(), 'create the parent tag').toBeTruthy()
  const parentId = (await parentRes.json()).id as string
  const childRes = await page.request.put('/api/tag', {
    form: { name: hiddenName, color: '#996633', parent: parentId },
  })
  expect(childRes.ok(), 'create the same-named tag under it').toBeTruthy()
  const childId = (await childRes.json()).id as string
  const rootRes = await page.request.put('/api/tag', { form: { name: hiddenPanelName, color: '#669933' } })
  expect(rootRes.ok(), 'create the tag the panel will be opened for').toBeTruthy()
  const rootId = (await rootRes.json()).id as string
  cleanup.defer('delete the admin tags', async () => {
    await deleteTagApi(page.request, childId)
    await deleteTagApi(page.request, parentId)
    await deleteTagApi(page.request, rootId)
  })

  // --- Second account: the tag management page, a name only admin can see ---
  const userCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the second account context', () => userCtx.close())
  const userPage = await userCtx.newPage()
  await login(userPage, viewer, PASSWORD)
  const userRequests = recordApiRequests(userPage)

  await freshGoto(userPage, '/#/tag', ROUTE_ROOT.tagList)
  userRequests.clear()
  await userPage.getByPlaceholder('Tag name').fill(hiddenName)
  // The region is there for every name; for this one it stays exactly as empty as for any new name.
  await expect(userPage.locator('#tag-new-name-duplicate')).toHaveText('')
  await expect(userPage.locator('.tag-duplicate-notice')).toHaveCount(0)
  // Only the requests that could answer "does this name exist" are judged, so a late boot request
  // of the page (the theme stylesheet, the icon set) cannot fail this: none may carry the typed
  // name, and the tag list — settled before the typing began — is not read again.
  expect(userRequests.mentioning(hiddenName), 'no request carries the typed name').toEqual([])
  expect(
    userRequests.calls().filter((call) => call === 'GET /api/tag/list'),
    'typing does not re-read the tag list',
  ).toEqual([])

  await userPage.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(userPage.locator('.tag-tree').getByText(hiddenName, { exact: true })).toBeVisible()
  expect(userRequests.mentioning(hiddenName), 'the create is the only request naming the tag').toEqual([
    'PUT /api/tag',
  ])
  const userTagId = await tagIdByName(userPage, hiddenName)
  cleanup.defer('delete the second account\'s tag', () => deleteTagApi(page.request, userTagId))

  // --- Second account: the document editor's create panel, again a name only admin can see ---
  await freshGoto(userPage, '/#/document/add', ROUTE_ROOT.documentEdit)
  userRequests.clear()
  await typeInTagSearch(userPage, hiddenPanelName)
  const createRow = userPage.locator('.tp-create-row')
  await expect(createRow, 'the picker cannot see the admin tag, so it offers to create it').toBeVisible()
  await createRow.click()
  const panel = userPage.locator('.tag-create-panel')
  await expect(panel.locator('#tag-create-name')).toHaveValue(hiddenPanelName)
  await expect(panel.locator('#tag-create-name-duplicate')).toHaveText('')
  await expect(panel.locator('.tag-duplicate-notice')).toHaveCount(0)

  // In the same panel, a name that IS one of this account's own tags (made on the tag page
  // above) is pointed out — and the warning goes again when the name moves back. The picker is
  // not reopened for this: on the mobile layout the chosen chip covers the field's middle.
  const nameField = panel.locator('#tag-create-name')
  await nameField.fill(hiddenName)
  await expect(panel.locator('.tag-duplicate-notice')).toHaveText(
    `A tag named “${hiddenName}” already exists among the tags you can see (${hiddenName}). ` +
      'Creating it again adds a second, separate tag.',
  )
  await expect(nameField).toHaveAttribute('aria-describedby', 'tag-create-name-duplicate')
  const saveButton = panel.locator('.tag-create-actions').getByRole('button', { name: 'Save' })
  await expect(saveButton, 'a warning, never a block').toBeEnabled()
  await nameField.fill(hiddenPanelName)
  await expect(panel.locator('.tag-duplicate-notice')).toHaveCount(0)

  // Before Save, the panel's typing has asked the server nothing: the tag list (settled before
  // the recorder was cleared) was not read again on any keystroke, and neither typed name left
  // the page.
  await requestBarrier(userPage)
  expect(
    userRequests.calls().filter((call) => call === 'GET /api/tag/list'),
    'no keystroke in the panel re-reads the tag list',
  ).toEqual([])
  expect(userRequests.mentioning(hiddenPanelName), 'the panel name has not left the page').toEqual([])
  expect(userRequests.mentioning(hiddenName), 'nor has the other name typed there').toEqual([])

  await saveButton.click()
  await expect(panel).toHaveCount(0)
  expect(userRequests.mentioning(hiddenPanelName), 'the create is the only request naming the tag').toEqual([
    'PUT /api/tag',
  ])
  const userPanelTagId = await tagIdByName(userPage, hiddenPanelName)
  cleanup.defer('delete the second account\'s panel tag', () => deleteTagApi(page.request, userPanelTagId))

  // --- Admin: the visible case on the tag management page, case and trailing space included ---
  const typed = hiddenName.toUpperCase()
  await freshGoto(page, '/#/tag', ROUTE_ROOT.tagList)
  await page.getByPlaceholder('Tag name').fill(`${typed} `)
  // The admin account may also see the second account's same-named tag, so the warning is read
  // for what this step is about — the typed name and the admin tag's path through its parent —
  // rather than for which of its two wordings applies (both are pinned by the unit tests).
  const adminNotice = page.locator('.tag-duplicate-notice')
  await expect(adminNotice).toContainText(`“${typed}”`)
  await expect(adminNotice).toContainText(`${parentName} › ${hiddenName}`)
  await expect(adminNotice).toContainText('among the tags you can see')
  const createButton = page.getByRole('button', { name: 'Create', exact: true })
  await expect(createButton, 'a warning, never a block').toBeEnabled()
  await createButton.click()
  await expect(page.locator('.tag-tree').getByText(typed, { exact: true })).toBeVisible()
  const secondId = await tagIdByName(page, typed)
  cleanup.defer('delete the admin\'s second same-named tag', () => deleteTagApi(page.request, secondId))

  // Two separate tags now: the original under its parent, and the new one at root level.
  const listRes = await page.request.get('/api/tag/list')
  const tags = (await listRes.json()).tags as Array<{ id: string; name: string; parent?: string }>
  const sameNamed = tags.filter((t) => t.name.toLowerCase() === hiddenName.toLowerCase())
  expect(sameNamed.map((t) => t.id).sort()).toEqual(
    expect.arrayContaining([childId, secondId].sort()),
  )
  expect(tags.find((t) => t.id === childId)?.parent).toBe(parentId)
  expect(tags.find((t) => t.id === secondId)?.parent ?? null).toBeNull()
})
