import { test, expect, request as pwRequest, type Page } from './fixtures'
import {
  unique,
  uniqueTag,
  deleteUserApi,
  deleteTagApi,
  tagTreePanel,
  closeNav,
  toggleTagFilter,
  expectTagNodeState,
  gotoRouteReady,
  expectRouteReady,
  ROUTE_ROOT,
} from './helpers'

// One browser tab, two accounts. Logout is an SPA route change, not a reload, so whatever the app
// cached for the first account is still in memory when the second signs in on the same tab. The
// tag list is cached for a minute: a second account signing in inside that window must still get
// its own list from the server, and must never be shown the first account's private tag names.

const PASSWORD = 'Password1e2e'

async function createUserApi(admin: Page, username: string): Promise<void> {
  const res = await admin.request.put('/api/user', {
    form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
  })
  expect(res.ok(), `seeding user ${username} must succeed (HTTP ${res.status()})`).toBeTruthy()
}

// Sign in through the form already on screen — no page.goto, so the tab is never reloaded.
async function signInOnCurrentForm(page: Page, username: string): Promise<void> {
  await expect(page).toHaveURL(/#\/login/)
  await page.getByLabel('Username').fill(username)
  await page.locator('#login-pass').fill(PASSWORD)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page).toHaveURL(/#\/document$/)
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

  // From here on the tab must not be reloaded: a marker on the window survives only a same-document
  // account change.
  await page.evaluate(() => {
    ;(window as unknown as { __sameDocument: boolean }).__sameDocument = true
  })

  // --- Alice logs out through the header; Bob signs in on the same tab well inside the cache window ---
  await page.getByRole('button', { name: 'Logout' }).click()
  await expect(page).toHaveURL(/#\/login/)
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

  const state = await page.evaluate(() => {
    const w = window as unknown as { __sameDocument?: boolean; __leaked?: boolean }
    return { sameDocument: w.__sameDocument ?? false, leaked: w.__leaked ?? null }
  })
  expect(state.sameDocument, 'the account change happened without a reload').toBe(true)
  expect(state.leaked, 'Alice’s tag name was never painted during Bob’s session').toBe(false)
  await expect
    .poll(() => tagListAnswers.some((names) => names.includes(bobTag) && !names.includes(aliceTag)), {
      message: 'Bob’s own tag list was answered by the server (GET, 2xx, his tag, not hers)',
    })
    .toBe(true)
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

  await page.getByRole('button', { name: 'Logout' }).click()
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
