import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, request as pwRequest, type APIRequestContext, type Page } from './fixtures'
import {
  unique,
  uniqueTag,
  deleteUserApi,
  deleteTagApi,
  tagTreePanel,
  closeNav,
  openNav,
  toggleTagFilter,
  expectTagNodeState,
  gotoRouteReady,
  expectRouteReady,
  ROUTE_ROOT,
  signOut,
} from './helpers'
import { SHELL } from './shell'

// One browser tab, two accounts. The login screen never opens in a document an account has worked in:
// the document is replaced first, which ends whatever the first account still had running (a request
// whose answer would navigate or show a message) and drops what the app cached for it. The second
// account must get its own data from the server, and must never be shown the first one's private tag
// names, be taken to its documents or be told about its work.

const PASSWORD = 'Password1e2e'

async function createUserApi(admin: Page, username: string): Promise<void> {
  const res = await admin.request.put('/api/user', {
    form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
  })
  expect(res.ok(), `seeding user ${username} must succeed (HTTP ${res.status()})`).toBeTruthy()
}

// Sign in through the form already on screen — no page.goto, so nothing but the app itself decides
// whether the document is replaced.
async function signInOnCurrentForm(page: Page, username: string): Promise<void> {
  await expect(page).toHaveURL(/#\/login/)
  await page.getByLabel('Username').fill(username)
  await page.locator('#login-pass').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/#\/document$/)
}

type MarkedWindow = Window & { __firstAccountsDocument?: boolean; __toasts?: string[] }

// A marker on the window lives exactly as long as its document.
async function markDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window as MarkedWindow).__firstAccountsDocument = true
  })
}

// Call before any credentials are entered: the form on screen has to belong to a new document.
async function expectFormInFreshDocument(page: Page): Promise<void> {
  await expect(page).toHaveURL(/#\/login/)
  await expect(page.locator('#login-user')).toBeVisible()
  const marked = await page.evaluate(() => (window as MarkedWindow).__firstAccountsDocument ?? false)
  expect(marked, 'the first account’s document is gone before anyone can sign in').toBe(false)
}

// Alice starts duplicating a document she has open, and the answer is held back. The copy really is
// made by the server; only the delivery of the answer waits for `release`.
async function startHeldDuplicate(page: Page): Promise<{ copyId: string; release: () => Promise<void> }> {
  const docRes = await page.request.put('/api/document', {
    form: { title: unique('E2E late copy'), language: 'eng' },
  })
  expect(docRes.ok(), 'Alice creates her document').toBeTruthy()
  const sourceId = (await docRes.json()).id as string
  await gotoRouteReady(page, `/#/document/view/${sourceId}/content`, ROUTE_ROOT.documentContent)

  let open: () => void = () => {}
  const held = new Promise<void>((resolve) => (open = resolve))
  let delivered: () => void = () => {}
  const delivery = new Promise<void>((resolve) => (delivered = resolve))
  let answered: (id: string) => void = () => {}
  const answer = new Promise<string>((resolve) => (answered = resolve))
  await page.route('**/api/document/*/duplicate', async (route) => {
    const response = await route.fetch()
    answered((await response.json()).id as string)
    await held
    // The browser drops the request together with the document that sent it.
    await route.fulfill({ response }).catch(() => {})
    delivered()
  })
  await page.getByRole('button', { name: 'Duplicate', exact: true }).click()
  const copyId = await answer
  expect(copyId, 'the server made the copy').toBeTruthy()
  return {
    copyId,
    release: () => {
      open()
      return delivery
    },
  }
}

// Bob signs in on the form on screen and the held answer is let go in his session.
async function signInAndExpectNoTraceOf(
  page: Page,
  username: string,
  duplicate: { copyId: string; release: () => Promise<void> },
): Promise<void> {
  // Every address the tab goes to from here on, and every message it shows: a message or a detour
  // that is gone again by the time of an assertion still counts.
  const visited: string[] = []
  page.on('framenavigated', (frame) => visited.push(frame.url()))
  await page.evaluate(() => {
    const toasts: string[] = []
    ;(window as MarkedWindow).__toasts = toasts
    new MutationObserver(() => {
      for (const el of Array.from(document.querySelectorAll('.p-toast-message'))) toasts.push(el.textContent ?? '')
    }).observe(document.body, { subtree: true, childList: true })
  })
  await signInOnCurrentForm(page, username)
  await expect(page.locator(ROUTE_ROOT.documentList)).toBeVisible()

  await duplicate.release()
  // A round trip through the app after the release, so a late handler has had its turn.
  const me = await page.evaluate(async () => (await (await fetch('api/user')).json()).username as string)
  expect(me, 'the session is the second account’s').toBe(username)
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))))

  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  expect(visited.filter((url) => url.includes(duplicate.copyId)), 'never taken to the copy').toEqual([])
  expect(await page.evaluate(() => (window as MarkedWindow).__toasts), 'no message of the first account').toEqual([])
}

test('the next account signed in on the same tab never sees the previous account’s private tags', async ({
  page: admin,
  browser,
  baseURL,
  cleanup,
}) => {
  const alice = unique('swa').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const bob = unique('swb').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const aliceTag = uniqueTag('alice-private')
  const bobTag = uniqueTag('bob-own')

  await createUserApi(admin, alice)
  cleanup.defer('delete the first account', () => deleteUserApi(admin.request, alice))
  await createUserApi(admin, bob)
  cleanup.defer('delete the second account', () => deleteUserApi(admin.request, bob))

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the shared tab context', () => ctx.close())
  const page = await ctx.newPage()

  // --- Alice signs in and sees her private tag in the tag tree ---
  await gotoRouteReady(page, '/#/login', ROUTE_ROOT.login)
  await signInOnCurrentForm(page, alice)
  const aliceTagRes = await page.request.put('/api/tag', { form: { name: aliceTag, color: '#3399cc' } })
  expect(aliceTagRes.ok(), 'Alice creates her private tag').toBeTruthy()
  const aliceTagId = (await aliceTagRes.json()).id as string
  cleanup.defer('delete Alice’s tag', () => deleteTagApi(admin.request, aliceTagId))
  // Her session loads the tag list once, with the tag in it; this reload is Alice's own and
  // happens before the account change under test.
  await page.reload()
  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  await expect((await tagTreePanel(page)).getByRole('button', { name: aliceTag })).toBeVisible()
  await closeNav(page)

  // Bob's own tag, created with his credentials through a separate request context so the tab's
  // cookies stay Alice's.
  const bobApi = await pwRequest.newContext({ baseURL })
  cleanup.defer('dispose Bob’s API context', () => bobApi.dispose())
  const bobLogin = await bobApi.post('/api/user/login', { form: { username: bob, password: PASSWORD } })
  expect(bobLogin.ok(), 'Bob’s API login').toBeTruthy()
  const bobTagRes = await bobApi.put('/api/tag', { form: { name: bobTag, color: '#33cc99' } })
  expect(bobTagRes.ok(), 'Bob creates his own tag').toBeTruthy()
  const bobTagId = (await bobTagRes.json()).id as string
  cleanup.defer('delete Bob’s tag', () => deleteTagApi(admin.request, bobTagId))

  await markDocument(page)

  // --- Alice logs out through the header; Bob signs in on the same tab well inside the cache window ---
  await signOut(page)
  await expectFormInFreshDocument(page)
  // Alice's layout is gone with her session; from now on her tag name must never be painted.
  await expect(page.locator('body')).not.toContainText(aliceTag)
  await page.evaluate((name) => {
    const w = window as unknown as { __leaked: boolean }
    w.__leaked = false
    new MutationObserver(() => {
      if (document.body.textContent?.includes(name)) w.__leaked = true
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  }, aliceTag)
  // Every tag list the server answers from here on, by the names it carries.
  const tagListAnswers: string[][] = []
  page.on('response', async (res) => {
    if (res.request().method() !== 'GET' || !new URL(res.url()).pathname.endsWith('/api/tag/list') || !res.ok()) return
    tagListAnswers.push(((await res.json()).tags as Array<{ name: string }>).map((t) => t.name))
  })
  await signInOnCurrentForm(page, bob)

  const tree = await tagTreePanel(page)
  await expect(tree.getByRole('button').first(), 'Bob’s tag tree renders').toBeVisible()
  await expect(tree.getByRole('button', { name: aliceTag }), 'Alice’s private tag is not shown to Bob').toHaveCount(0)
  await expect(tree.getByRole('button', { name: bobTag }), 'Bob sees his own tag list').toBeVisible()
  await closeNav(page)

  const leaked = await page.evaluate(() => (window as unknown as { __leaked?: boolean }).__leaked ?? null)
  expect(leaked, 'Alice’s tag name was never painted during Bob’s session').toBe(false)
  await expect
    .poll(() => tagListAnswers.some((names) => names.includes(bobTag) && !names.includes(aliceTag)), {
      message: 'Bob’s own tag list was answered by the server (GET, 2xx, his tag, not hers)',
    })
    .toBe(true)
})

for (const ending of ['signs out', 'has her session expire'] as const) {
  test(`a duplicate still running when its owner ${ending} never reaches the next account`, async ({
    page: admin,
    browser,
    cleanup,
  }) => {
    const alice = unique('swl').replace(/[^a-z0-9]/gi, '').toLowerCase()
    const bob = unique('swm').replace(/[^a-z0-9]/gi, '').toLowerCase()
    await createUserApi(admin, alice)
    cleanup.defer('delete the first account', () => deleteUserApi(admin.request, alice))
    await createUserApi(admin, bob)
    cleanup.defer('delete the second account', () => deleteUserApi(admin.request, bob))

    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    cleanup.defer('close the shared tab context', () => ctx.close())
    const page = await ctx.newPage()
    await gotoRouteReady(page, '/#/login', ROUTE_ROOT.login)
    await signInOnCurrentForm(page, alice)
    const duplicate = await startHeldDuplicate(page)
    await markDocument(page)

    if (ending === 'signs out') {
      await signOut(page)
    } else {
      await ctx.clearCookies()
      await page.evaluate(() => {
        window.location.hash = '#/login'
      })
    }

    await expectFormInFreshDocument(page)
    await signInAndExpectNoTraceOf(page, bob, duplicate)
  })
}

test('a sign-out the server does not answer says so instead of showing the login form', async ({
  page: admin,
  browser,
  cleanup,
}) => {
  const alice = unique('swf').replace(/[^a-z0-9]/gi, '').toLowerCase()
  await createUserApi(admin, alice)
  cleanup.defer('delete the account', () => deleteUserApi(admin.request, alice))

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the tab context', () => ctx.close())
  const page = await ctx.newPage()
  await gotoRouteReady(page, '/#/login', ROUTE_ROOT.login)
  await signInOnCurrentForm(page, alice)

  await page.route('**/api/user/logout', (route) => route.fulfill({ status: 502, body: '' }))
  await signOut(page)
  const warning = page.getByRole('alert').filter({ hasText: 'did not confirm the sign-out' })
  await expect(warning).toBeVisible()
  await expect(page.locator('#login-user')).toHaveCount(0)
  await page.reload()
  await expect(warning, 'a reload does not hide it').toBeVisible()

  await page.unroute('**/api/user/logout')
  await warning.getByRole('button', { name: 'Retry' }).click()
  await expect(page.locator('#login-user')).toBeVisible()
  await expect(warning).toHaveCount(0)
  const who = await page.request.get('/api/user')
  expect((await who.json()).anonymous, 'the session is over on the server').toBe(true)
})

test('reopening a filtered list after signing out and in again applies its filter', async ({
  page: admin,
  browser,
  cleanup,
}) => {
  const alice = unique('swr').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const aliceTag = uniqueTag('alice-reopen')
  await createUserApi(admin, alice)
  cleanup.defer('delete the account', () => deleteUserApi(admin.request, alice))

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the tab context', () => ctx.close())
  const page = await ctx.newPage()
  await gotoRouteReady(page, '/#/login', ROUTE_ROOT.login)
  await signInOnCurrentForm(page, alice)
  const tagRes = await page.request.put('/api/tag', { form: { name: aliceTag, color: '#3399cc' } })
  expect(tagRes.ok(), 'Alice creates her tag').toBeTruthy()
  const tagId = (await tagRes.json()).id as string
  cleanup.defer('delete Alice’s tag', () => deleteTagApi(admin.request, tagId))
  await page.reload()
  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)

  // Alice filters by her tag; that filtered list is the URL she will come back to.
  await toggleTagFilter(page, aliceTag)
  await expect(page).toHaveURL(new RegExp(`tags=${tagId}`))
  const filteredHash = new URL(page.url()).hash

  await signOut(page)
  await expect(page).toHaveURL(/#\/login/)

  // She signs in again on the same tab and reopens the filtered list (a bookmark, a pasted link)
  // before her tag list has come back — a slow tag list is all it takes.
  let releaseTagList: () => void = () => {}
  const tagListHeld = new Promise<void>((resolve) => {
    releaseTagList = resolve
  })
  await page.route('**/api/tag/list', async (route) => {
    await tagListHeld
    await route.continue()
  })
  await signInOnCurrentForm(page, alice)
  await page.evaluate((hash) => {
    window.location.hash = hash
  }, filteredHash)
  await expect(page).toHaveURL(new RegExp(`tags=${tagId}`))
  // Released, the held request and every later one go straight through; the context's close
  // drops the route.
  releaseTagList()

  await expectTagNodeState(page, aliceTag, { pressed: 'true' })
  await expect(page, 'the filter stays in the URL').toHaveURL(new RegExp(`tags=${tagId}`))
})

// What one account owns: a document with a picture, and a saved filter that finds it.
async function seedBelongings(request: APIRequestContext, owner: string) {
  const title = unique(`${owner} document`)
  const fileName = `${unique(owner)}.png`
  const filterName = unique(`${owner} filter`)
  const doc = await request.put('/api/document', { form: { title, language: 'eng' } })
  expect(doc.ok(), `${owner}'s document`).toBeTruthy()
  const docId = (await doc.json()).id as string
  const file = await request.put('/api/file', {
    multipart: {
      id: docId,
      file: { name: fileName, mimeType: 'image/png', buffer: readFileSync(join(import.meta.dirname, 'fixtures', 'wide.png')) },
    },
  })
  expect(file.ok(), `${owner}'s picture`).toBeTruthy()
  const fileId = (await file.json()).id as string
  const filter = await request.put('/api/savedfilter', { form: { name: filterName, query: `search=${owner}` } })
  expect(filter.ok(), `${owner}'s saved filter`).toBeTruthy()
  return { title, fileName, filterName, docId, fileId }
}

test('the next account on the same tab never sees the documents, previews or saved filters of the previous one', async ({
  page: admin,
  browser,
  baseURL,
  cleanup,
}) => {
  test.skip(SHELL !== 'new', 'only the new shell keeps the saved filters on screen')
  test.slow()
  const alice = unique('swp').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const bob = unique('swq').replace(/[^a-z0-9]/gi, '').toLowerCase()
  await createUserApi(admin, alice)
  cleanup.defer('delete the first account', () => deleteUserApi(admin.request, alice))
  await createUserApi(admin, bob)
  cleanup.defer('delete the second account', () => deleteUserApi(admin.request, bob))

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the shared tab context', () => ctx.close())
  const page = await ctx.newPage()

  // --- Alice has her document with its picture on screen, and her filter in the panel ---
  await gotoRouteReady(page, '/#/login', ROUTE_ROOT.login)
  await signInOnCurrentForm(page, alice)
  const hers = await seedBelongings(page.request, alice)
  await page.reload()
  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  await expect(page.getByText(hers.title).first()).toBeVisible()
  await expect((await openNav(page)).getByRole('link', { name: hers.filterName })).toBeVisible()
  await closeNav(page)
  await gotoRouteReady(page, `/#/document/view/${hers.docId}/content`, ROUTE_ROOT.documentContent)
  await expect(page.getByRole('img', { name: hers.fileName })).toBeVisible()

  const bobApi = await pwRequest.newContext({ baseURL })
  cleanup.defer('dispose Bob’s API context', () => bobApi.dispose())
  const bobLogin = await bobApi.post('/api/user/login', { form: { username: bob, password: PASSWORD } })
  expect(bobLogin.ok(), 'Bob’s API login').toBeTruthy()
  const his = await seedBelongings(bobApi, bob)

  // From the first line of every document that follows, anything of hers in the page is written down,
  // attributes included. It stays written down when it is gone again a moment later.
  const traces: string[] = []
  await ctx.exposeFunction('__reportTrace', (what: string) => traces.push(what))
  await ctx.addInitScript((needles) => {
    const report = (window as unknown as { __reportTrace: (what: string) => void }).__reportTrace
    new MutationObserver(() => {
      const html = document.documentElement.outerHTML
      for (const needle of needles) if (html.includes(needle)) report(needle)
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  }, Object.values(hers))
  await markDocument(page)
  await signOut(page)
  await expectFormInFreshDocument(page)

  // --- Bob's answers are held back, so whatever is on screen meanwhile is not his ---
  const asked = { filters: 0, list: 0 }
  const requestedOfHers: string[] = []
  page.on('request', (request) => {
    if (request.url().includes(hers.docId) || request.url().includes(hers.fileId)) requestedOfHers.push(request.url())
  })
  let release: () => void = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/api\/(savedfilter|document\/list|document\/[0-9a-f-]{36}|file\/)/, async (route) => {
    if (route.request().url().includes('/savedfilter')) asked.filters++
    if (route.request().url().includes('/document/list')) asked.list++
    await released
    await route.continue().catch(() => {})
  })
  await signInOnCurrentForm(page, bob)
  await expect(page.locator(ROUTE_ROOT.documentList)).toBeVisible()
  await expect.poll(() => Math.min(asked.filters, asked.list), { message: 'both are asked for again' }).toBeGreaterThan(0)
  const waiting = await openNav(page)
  await expect(waiting.getByRole('link', { name: 'Documents', exact: true })).toBeVisible()
  await expect(waiting.locator('.panel-filter')).toHaveCount(0)
  await closeNav(page)

  release()
  await expect(page.getByText(his.title).first()).toBeVisible()
  const panel = await openNav(page)
  await expect(panel.locator('.panel-filter')).toHaveText([his.filterName])
  await closeNav(page)
  await gotoRouteReady(page, `/#/document/view/${his.docId}/content`, ROUTE_ROOT.documentContent)
  await expect(page.getByRole('img', { name: his.fileName })).toBeVisible()

  expect(traces, 'nothing of the first account was in the page at any moment').toEqual([])
  expect(requestedOfHers, 'and nothing of hers was asked for').toEqual([])

  // The watch itself works: her own session still shows what it looks for.
  await page.evaluate((title) => document.body.append(title), hers.title)
  await expect.poll(() => traces).toContain(hers.title)
})
