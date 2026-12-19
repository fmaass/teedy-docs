import { test, expect, type APIRequestContext, type Page } from './fixtures'
import {
  unique,
  uniqueTag,
  deleteDocApi,
  deleteTagApi,
  deleteUserApi,
  gotoRouteReady,
  login,
  toggleTagFilter,
  ROUTE_ROOT,
} from './helpers'

// Leaving the document form with unsaved work asks first. The history handling, the editor's focus and
// the browser's own unload prompt exist only in a real browser, so they are checked here.

const PASSWORD = 'Password1e2e'

async function seedDocument(request: APIRequestContext, title: string, description = ''): Promise<string> {
  const res = await request.put('/api/document', { form: { title, language: 'eng', description } })
  expect(res.ok(), `create document ${title} (HTTP ${res.status()})`).toBeTruthy()
  return (await res.json()).id as string
}

const editUrl = (id: string) => `/#/document/edit/${id}`
const question = (page: Page) => page.getByRole('alertdialog', { name: 'Discard unsaved changes?' })
const titleField = (page: Page) => page.locator('#edit-title')
const openHistory = (page: Page) => page.getByRole('button', { name: 'Activity history', exact: true }).click()

async function keepEditing(page: Page): Promise<void> {
  await question(page).getByRole('button', { name: 'Keep editing' }).click()
  await expect(question(page)).toBeHidden()
}

async function discard(page: Page): Promise<void> {
  await question(page).getByRole('button', { name: 'Discard and continue' }).click()
  await expect(question(page)).toBeHidden()
}

async function openForm(page: Page, id: string, title: string): Promise<void> {
  await gotoRouteReady(page, editUrl(id), ROUTE_ROOT.documentEdit)
  await expect(titleField(page)).toHaveValue(title)
}

test('a changed field: staying keeps the form, leaving drops the change', async ({ page, cleanup }) => {
  const title = unique('leave-field')
  const id = await seedDocument(page.request, title)
  cleanup.defer('delete the document', () => deleteDocApi(page.request, id))

  await openForm(page, id, title)
  await titleField(page).fill(`${title} changed`)
  await openHistory(page)
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await expect(page).toHaveURL(new RegExp(`#/document/edit/${id}$`))
  await expect(titleField(page)).toHaveValue(`${title} changed`)

  // Escape is the same answer.
  await openHistory(page)
  await expect(question(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(question(page)).toBeHidden()
  await expect(titleField(page)).toHaveValue(`${title} changed`)

  await openHistory(page)
  await discard(page)
  await expect(page.locator(ROUTE_ROOT.history)).toBeVisible()
  const stored = await page.request.get(`/api/document/${id}`)
  expect((await stored.json()).title).toBe(title)
})

test('a clean form is left without a question, also after a change was undone', async ({ page, cleanup }) => {
  const title = unique('leave-clean')
  const id = await seedDocument(page.request, title, '<p>two words, <a href="https://example.org">a link</a></p><pre>a  line</pre>')
  cleanup.defer('delete the document', () => deleteDocApi(page.request, id))

  await openForm(page, id, title)
  await openHistory(page)
  await expect(page.locator(ROUTE_ROOT.history)).toBeVisible()

  await openForm(page, id, title)
  const editor = page.locator('#edit-desc .ql-editor')
  await expect(editor).toContainText('two words')
  await editor.click()
  await page.keyboard.press('Home')
  await page.keyboard.type('X')
  await expect(editor).toContainText('X')
  await page.keyboard.press('Backspace')
  await expect(editor).not.toContainText('X')
  await titleField(page).fill('something else')
  await titleField(page).fill(title)
  await openHistory(page)
  await expect(page.locator(ROUTE_ROOT.history)).toBeVisible()
  await expect(question(page)).toHaveCount(0)
})

test('a queued file asks, and is still queued after staying', async ({ page }) => {
  await gotoRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await page.locator('.p-fileupload-advanced input[type="file"]').setInputFiles({
    name: 'queued.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('queued'),
  })
  await expect(page.getByText('queued.txt')).toBeVisible()
  await openHistory(page)
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await expect(page.getByText('queued.txt')).toBeVisible()
  await openHistory(page)
  await discard(page)
  await expect(page.locator(ROUTE_ROOT.history)).toBeVisible()
})

test('browser back and forward ask, and staying leaves the history as it was', async ({ page, cleanup }) => {
  const title = unique('leave-back')
  const id = await seedDocument(page.request, title)
  cleanup.defer('delete the document', () => deleteDocApi(page.request, id))

  await gotoRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  await gotoRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  await openForm(page, id, title)
  await openHistory(page)
  await expect(page.locator(ROUTE_ROOT.history)).toBeVisible()
  await page.goBack()
  await expect(titleField(page)).toHaveValue(title)
  await titleField(page).fill(`${title} changed`)

  for (const step of ['goForward', 'goBack', 'goForward'] as const) {
    await page[step]()
    await expect(question(page), step).toBeVisible()
    await keepEditing(page)
    await expect(page, step).toHaveURL(new RegExp(`#/document/edit/${id}$`))
    await expect(titleField(page)).toHaveValue(`${title} changed`)
  }

  // Back pressed twice before answering is still one question, and staying undoes both steps.
  await page.evaluate(() => {
    window.history.back()
    window.history.back()
  })
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await expect(page).toHaveURL(new RegExp(`#/document/edit/${id}$`))

  // Going back and returning before answering is an answer too.
  await page.evaluate(() => window.history.back())
  await expect(question(page)).toBeVisible()
  await page.evaluate(() => window.history.forward())
  await expect(question(page)).toBeHidden()
  await expect(page).toHaveURL(new RegExp(`#/document/edit/${id}$`))
  await expect(titleField(page)).toHaveValue(`${title} changed`)

  // A pasted address that redirects is refused like any other.
  await page.evaluate(() => {
    window.location.hash = '#/browse'
  })
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await expect(page).toHaveURL(new RegExp(`#/document/edit/${id}$`))

  // Were the history off by one, this would not end on the list.
  await page.goBack()
  await discard(page)
  await expect(page).toHaveURL(/#\/document$/)
  await expect(page.locator(ROUTE_ROOT.documentList)).toBeVisible()
})

test('switching to another document in the same form', async ({ page, cleanup }) => {
  const first = unique('leave-first')
  const second = unique('leave-second')
  const firstId = await seedDocument(page.request, first, '<p>first text</p>')
  cleanup.defer('delete the first document', () => deleteDocApi(page.request, firstId))
  const secondId = await seedDocument(page.request, second, '<p>second text</p>')
  cleanup.defer('delete the second document', () => deleteDocApi(page.request, secondId))

  await openForm(page, firstId, first)
  const editor = page.locator('#edit-desc .ql-editor')
  await expect(editor).toHaveText('first text')
  // The editor keeps the focus, which closing the question gives back to it.
  await editor.click()
  await page.keyboard.type('X')
  const switchTo = (id: string) =>
    page.evaluate((hash) => {
      window.location.hash = hash
    }, `#/document/edit/${id}`)

  await switchTo(secondId)
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await expect(page).toHaveURL(new RegExp(`#/document/edit/${firstId}$`))
  await expect(titleField(page)).toHaveValue(first)
  await expect(editor).toContainText('X')

  await switchTo(secondId)
  await discard(page)
  await expect(titleField(page)).toHaveValue(second)
  await expect(editor).toHaveText('second text')
  await openHistory(page)
  await expect(page.locator(ROUTE_ROOT.history)).toBeVisible()
})

test('a tag chosen in the tree and then not followed does not stay selected', async ({ page, cleanup }) => {
  const tag = uniqueTag('leave-tag')
  const res = await page.request.put('/api/tag', { form: { name: tag, color: '#3399cc' } })
  expect(res.ok()).toBeTruthy()
  const tagId = (await res.json()).id as string
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))

  await gotoRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await titleField(page).fill('draft')
  await toggleTagFilter(page, tag)
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await titleField(page).fill('')
  await page.evaluate(() => {
    window.location.hash = '#/document'
  })
  await expect(page.locator(ROUTE_ROOT.documentList)).toBeVisible()
  await expect(page).not.toHaveURL(/tags=/)
})

test('closing or reloading the tab is stopped only while there is something to lose', async ({ page, cleanup }) => {
  const title = unique('leave-reload')
  const id = await seedDocument(page.request, title)
  cleanup.defer('delete the document', () => deleteDocApi(page.request, id))

  const prompts: string[] = []
  page.on('dialog', (dialog) => {
    prompts.push(dialog.type())
    void dialog.accept()
  })
  await openForm(page, id, title)
  // A browser shows the prompt only on a page the user has touched.
  await titleField(page).click()
  await page.reload()
  await expect(titleField(page)).toHaveValue(title)
  expect(prompts).toEqual([])

  await titleField(page).fill(`${title} changed`)
  await titleField(page).press('End')
  await page.reload()
  await expect(titleField(page)).toHaveValue(title)
  expect(prompts).toEqual(['beforeunload'])
})

test('signing out: staying keeps the session and the draft, leaving ends at the login form', async ({
  page: admin,
  browser,
  cleanup,
}) => {
  const username = unique('lvg').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const created = await admin.request.put('/api/user', {
    form: { username, password: PASSWORD, email: `${username}@example.com`, storage_quota: '100000000' },
  })
  expect(created.ok(), `seeding user ${username} (HTTP ${created.status()})`).toBeTruthy()
  cleanup.defer('delete the account', () => deleteUserApi(admin.request, username))

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the tab context', () => ctx.close())
  const page = await ctx.newPage()
  const prompts: string[] = []
  page.on('dialog', (dialog) => {
    prompts.push(dialog.type())
    void dialog.accept()
  })
  await login(page, username, PASSWORD)
  await gotoRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await titleField(page).fill('draft')

  const logout = page.getByRole('button', { name: 'Logout' })
  await logout.click()
  await expect(question(page)).toBeVisible()
  await keepEditing(page)
  await expect(titleField(page)).toHaveValue('draft')
  const whoAmI = await page.request.get('/api/user')
  expect((await whoAmI.json()).username, 'the session is alive').toBe(username)

  await logout.click()
  await discard(page)
  await expect(page).toHaveURL(/#\/login/)
  await expect(page.locator('#login-pass')).toBeVisible()
  expect(prompts, 'the browser did not ask a second time').toEqual([])
})
