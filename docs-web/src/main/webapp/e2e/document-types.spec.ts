import { test, expect, type APIRequestContext, type Page } from './fixtures'
import { confirmDanger, deleteUserApi, expectResponseOk, expectShell, gotoRaw, gotoRouteReady, login, ROUTE_ROOT, unique } from './helpers'
import { enterNewShell } from './shell'

// The page on which an administrator defines the document types. Only the new shell has it, so it is
// asked for here whichever shell the run is for.
test.beforeEach(({ page }) => enterNewShell(page.context()))

const ADDRESS = '/#/settings/document-types'

interface StoredType {
  id: string
  name: string
  metadata: { id: string; required: boolean }[]
}

async function storedTypes(request: APIRequestContext): Promise<StoredType[]> {
  const res = await request.get('/api/documenttype')
  await expectResponseOk(res, 'list the document types')
  return (await res.json()).document_types
}

async function deleteTypesNamed(request: APIRequestContext, name: string): Promise<void> {
  for (const type of await storedTypes(request)) {
    if (type.name === name) await expectResponseOk(await request.delete(`/api/documenttype/${type.id}`), `delete ${name}`)
  }
}

async function createField(request: APIRequestContext, name: string): Promise<string> {
  const res = await request.put('/api/metadata', { form: { name, type: 'STRING' } })
  await expectResponseOk(res, `create the field ${name}`)
  return (await res.json()).id
}

async function openPage(page: Page): Promise<void> {
  await gotoRouteReady(page, ADDRESS, ROUTE_ROOT.settingsDocumentTypes)
  await expectShell(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Document types' })).toBeVisible()
}

test('a type keeps its fields in the order given by keyboard, and the required one, after a reload', async ({ page, request, cleanup }) => {
  const typeName = unique('Contract')
  const first = unique('Party')
  const second = unique('Signed on')
  // First in, first out: the type goes before the fields it uses.
  cleanup.defer('delete the document type', () => deleteTypesNamed(request, typeName))
  const firstId = await createField(request, first)
  cleanup.defer('delete the first field', () => request.delete(`/api/metadata/${firstId}`))
  const secondId = await createField(request, second)
  cleanup.defer('delete the second field', () => request.delete(`/api/metadata/${secondId}`))

  await openPage(page)
  await page.getByRole('button', { name: 'Add document type' }).click()
  const editor = page.getByRole('dialog', { name: 'New document type' })
  await editor.getByLabel('Name', { exact: true }).fill(typeName)
  for (const field of [first, second]) {
    await editor.getByRole('combobox', { name: 'Add a field' }).click()
    await page.getByRole('option', { name: field, exact: true }).click()
  }
  await editor.locator(`[data-field-id="${secondId}"]`).getByRole('checkbox').check()
  await expect(editor.locator('[data-field-id] .field-name')).toHaveText([first, second])

  // By keyboard: the button has the focus and Enter moves the field, which keeps the focus.
  await editor.getByRole('button', { name: `Move ${second} up` }).focus()
  await page.keyboard.press('Enter')
  await expect(editor.locator('[data-field-id] .field-name')).toHaveText([second, first])
  await expect(editor.getByRole('button', { name: `Move ${second} down` })).toBeFocused()

  await editor.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Document type saved')).toBeVisible()
  await expect(editor).toBeHidden()

  await page.reload()
  await expectShell(page)
  const row = page.getByRole('row').filter({ hasText: typeName })
  await expect(row.locator('.type-fields li')).toHaveText([`${second} (required)`, first])

  const stored = (await storedTypes(request)).find((type) => type.name === typeName)
  expect(stored?.metadata).toEqual([
    { id: secondId, required: true },
    { id: firstId, required: false },
  ])
})

test('a type that documents use is not deleted, and the page says how many use it', async ({ page, request, cleanup }) => {
  const typeName = unique('Receipt')
  cleanup.defer('delete the document type', () => deleteTypesNamed(request, typeName))
  await expectResponseOk(await request.put('/api/documenttype', { form: { name: typeName } }), 'create the type')

  // No API gives a document a type yet, so the refusal the server sends for a type in use is played
  // here, word for word, and the type is then read back from the server itself.
  await page.route('**/api/documenttype/*', (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({
            type: 'DocumentTypeInUse',
            message: 'The document type is used by 3 document(s), including documents in the trash',
            count: 3,
          }),
        })
      : route.fallback(),
  )

  await openPage(page)
  await page.getByRole('button', { name: `Delete ${typeName}` }).click()
  await confirmDanger(page)
  await expect(page.locator('.in-use-message')).toHaveText(`"${typeName}" was not deleted: 3 documents use it, counting the trash.`)
  await expect(page.getByRole('row').filter({ hasText: typeName })).toBeVisible()
  expect((await storedTypes(request)).map((type) => type.name)).toContain(typeName)
})

test('someone without administration rights cannot open the page', async ({ page, browser, cleanup }) => {
  const username = unique('types').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const password = 'TypesPass123'
  const res = await page.request.put('/api/user', {
    form: { username, password, email: `${username}@example.com`, storage_quota: '100000000' },
  })
  await expectResponseOk(res, 'create the user')
  cleanup.defer('delete the user', () => deleteUserApi(page.request, username))

  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the context of the user', () => context.close())
  await enterNewShell(context)
  const userPage = await context.newPage()
  await login(userPage, username, password)
  await expectShell(userPage)

  // raw: the guard sends this request elsewhere, so the landing route is not the one asked for.
  await gotoRaw(userPage, ADDRESS)
  await expect(userPage).toHaveURL(/#\/document$/)
  await expectShell(userPage)
  await expect(userPage.locator(ROUTE_ROOT.settingsDocumentTypes)).toHaveCount(0)
  await gotoRouteReady(userPage, '/#/settings', ROUTE_ROOT.settingsHub)
  await expect(userPage.locator(ROUTE_ROOT.settingsHub).getByRole('link', { name: /Document types/ })).toHaveCount(0)
})
