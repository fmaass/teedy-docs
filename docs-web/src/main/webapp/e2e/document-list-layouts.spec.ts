import type { APIRequestContext } from '@playwright/test'
import { test, expect, type Page } from './fixtures'
import {
  confirmDanger,
  deleteDocApi,
  deleteTagApi,
  expectResponseOk,
  expectRouteReady,
  expectShell,
  gotoDocumentList,
  isMobileViewport,
  listSearch,
  ROUTE_ROOT,
  unique,
  uniqueTag,
} from './helpers'
import { enterNewShell } from './shell'

// The document list of the new shell. Search, order, title filter, selection, keys and bulk delete are one
// behaviour, so one test runs through all of it in each of the three layouts.

const LAYOUTS = [
  ['List', '.doc-table'],
  ['Compact', '.doc-compact'],
  ['Gallery', '.doc-gallery'],
] as const

// The limits of the old shell, where the filter has always been.
for (const [width, position] of [
  [1024, 'sticky'],
  [1025, 'static'],
] as const) {
  test(`the title filter is ${position} at ${width}px`, async ({ page, request, cleanup }) => {
    const token = unique('layout').replace(/-/g, '')
    const [id] = await createDocuments(request, token, [`Sticky ${token}`])
    cleanup.defer('purge the document', () => deleteDocApi(request, id))
    await page.setViewportSize({ width, height: 800 })
    await gotoDocumentList(page)
    await expectShell(page)
    await expect(page.locator('.quick-filter-row')).toHaveCSS('position', position)
  })
}

test.beforeEach(({ context }) => enterNewShell(context))

const titles = (page: Page) => page.locator('a.doc-title, .card-title')
const entry = (page: Page, title: string) =>
  page.locator('.doc-table tbody tr, .doc-line, .doc-card').filter({ hasText: title })
const link = (page: Page, title: string) => entry(page, title).locator('a.doc-title, a.card-open')
const box = (page: Page, title: string) => entry(page, title).getByRole('checkbox')
const bulkBar = (page: Page) => page.getByRole('toolbar', { name: 'Bulk actions' })

async function createTag(request: APIRequestContext, name: string): Promise<string> {
  const response = await request.put('/api/tag', { form: { name, color: '#3399cc' } })
  await expectResponseOk(response, `create tag ${name}`)
  return (await response.json()).id as string
}

/** Creates the documents in this order and waits until a search finds all of them. */
async function createDocuments(request: APIRequestContext, token: string, names: string[], tagId?: string) {
  const ids: string[] = []
  for (const [index, name] of names.entries()) {
    const form: Record<string, string> = { title: name, language: 'deu' }
    if (tagId && index === 0) form.tags = tagId
    const response = await request.put('/api/document', { form })
    await expectResponseOk(response, `create document ${name}`)
    ids.push((await response.json()).id as string)
  }
  await expect
    .poll(
      async () => (await (await request.get('/api/document/list', { params: { search: token } })).json()).total,
      { message: 'the search index holds the new documents' },
    )
    .toBe(names.length)
  return ids
}

async function openList(page: Page, layout: string, root: string) {
  await gotoDocumentList(page)
  await expectShell(page)
  await page.locator('.view-mode-toggle').getByText(layout, { exact: true }).click()
  await expect(page.locator(root)).toBeVisible()
}

async function sortBy(page: Page, order: string) {
  await page.locator('.sort-select').click()
  await page.getByRole('option', { name: order }).click()
}

for (const [layout, root] of LAYOUTS) {
  test(`${layout}: search, order, title filter, tag, selection, keys and bulk delete`, async ({ page, request, cleanup }) => {
    const token = unique('layout').replace(/-/g, '')
    const tagName = uniqueTag('layout')
    const tagId = await createTag(request, tagName)
    cleanup.defer('delete the tag', () => deleteTagApi(request, tagId))
    const contract = `Übungsleitervertrag ${token}`
    const invoice = `Rechnung ${token}`
    const report = `Bericht ${token}`
    const ids = await createDocuments(request, token, [invoice, contract, report], tagId)
    for (const id of ids) cleanup.defer(`purge document ${id}`, () => deleteDocApi(request, id))

    await openList(page, layout, root)

    // The beginning of a word is enough, and no Enter is pressed.
    await listSearch(page).pressSequentially(`${token} Übungsleit`)
    await expect(titles(page)).toHaveText([contract])
    await expect(page).toHaveURL(/search=/)

    await listSearch(page).fill(token)
    await expect(titles(page), 'the newest document comes first').toHaveText([report, contract, invoice])
    await sortBy(page, 'Created (oldest first)')
    await expect(titles(page)).toHaveText([invoice, contract, report])
    await sortBy(page, 'Title (A–Z)')
    await expect(titles(page)).toHaveText([report, invoice, contract])
    await sortBy(page, 'Title (Z–A)')
    await expect(titles(page)).toHaveText([contract, invoice, report])

    // A part from the middle of a word is for the filter of the loaded page.
    const titleFilter = page.getByPlaceholder('Filter loaded results…')
    await titleFilter.fill('leiterver')
    await expect(titles(page)).toHaveText([contract])
    await expect(page.locator('.quick-filter-count')).toHaveText('1 of 3 shown')
    await titleFilter.fill('')
    await expect(titles(page)).toHaveCount(3)

    // The selection is the same in the next layout.
    await box(page, invoice).check()
    await expect(bulkBar(page)).toContainText('1 selected')
    const other = LAYOUTS.find(([name]) => name !== layout)!
    await page.locator('.view-mode-toggle').getByText(other[0], { exact: true }).click()
    await expect(page.locator(other[1])).toBeVisible()
    await expect(box(page, invoice)).toBeChecked()
    await page.locator('.view-mode-toggle').getByText(layout, { exact: true }).click()
    await expect(page.locator(root)).toBeVisible()
    await expect(box(page, invoice)).toBeChecked()

    // The keys.
    await link(page, contract).focus()
    await page.keyboard.press('Escape')
    await expect(bulkBar(page)).toBeHidden()
    await page.keyboard.press('Shift+End')
    await expect(link(page, report)).toBeFocused()
    await expect(bulkBar(page)).toContainText('3 selected')
    await page.keyboard.press('Space')
    await expect(box(page, report)).not.toBeChecked()
    await expect(bulkBar(page)).toContainText('2 selected')

    await bulkBar(page).getByRole('button', { name: 'Delete' }).click()
    await confirmDanger(page)
    await expect(titles(page)).toHaveText([report])
    await expect(bulkBar(page)).toBeHidden()
    for (const id of ids.slice(0, 2)) {
      expect((await request.get(`/api/document/${id}`)).ok(), `document ${id} is gone`).toBe(false)
    }
    expect((await request.get(`/api/document/${ids[2]}`)).ok(), 'the other document is still there').toBe(true)
  })

  test(`${layout}: a click on a tag filters by it, the layout survives a reload, Enter opens the quick view`, async ({ page, request, cleanup }) => {
    const token = unique('layout').replace(/-/g, '')
    const tagName = uniqueTag('layout')
    const tagId = await createTag(request, tagName)
    cleanup.defer('delete the tag', () => deleteTagApi(request, tagId))
    const names = [`Tagged ${token}`, `Bare ${token}`]
    const ids = await createDocuments(request, token, names, tagId)
    for (const id of ids) cleanup.defer(`purge document ${id}`, () => deleteDocApi(request, id))

    await openList(page, layout, root)
    await listSearch(page).fill(token)
    await expect(titles(page)).toHaveCount(2)
    await entry(page, names[0]).getByRole('button', { name: tagName }).click()
    await expect(page).toHaveURL(new RegExp(`tags=${tagId}`))
    await expect(titles(page)).toHaveText([names[0]])

    await page.reload()
    await expectRouteReady(page, page.url(), ROUTE_ROOT.documentList)
    await expectShell(page)
    await expect(page.locator(root)).toBeVisible()
    await expect(titles(page)).toHaveText([names[0]])

    await link(page, names[0]).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Open', exact: true }), 'Enter opens the quick view').toBeVisible()
  })

  test(`${layout}: a tag added by right click survives a bulk tag`, async ({ page, request, cleanup }) => {
    test.skip(isMobileViewport(page), 'a touch screen has no right click')
    const token = unique('layout').replace(/-/g, '')
    const tagNames = [uniqueTag('first'), uniqueTag('second')]
    const tagIds: string[] = []
    for (const name of tagNames) {
      const id = await createTag(request, name)
      tagIds.push(id)
      cleanup.defer(`delete tag ${name}`, () => deleteTagApi(request, id))
    }
    const title = `Two tags ${token}`
    const [id] = await createDocuments(request, token, [title])
    cleanup.defer('purge the document', () => deleteDocApi(request, id))

    await openList(page, layout, root)
    await listSearch(page).fill(token)
    await expect(titles(page)).toHaveText([title])
    await box(page, title).check()

    await link(page, title).click({ button: 'right' })
    const menu = page.locator('.tag-quick-menu')
    await menu.locator('.tqm-filter-input').fill(tagNames[0])
    await menu.locator('.tqm-option').filter({ hasText: tagNames[0] }).click()
    // The choice closes the menu; the document itself shows the result.
    await expect(menu).toBeHidden()
    await expect(entry(page, title)).toContainText(tagNames[0])
    await expect(bulkBar(page)).toContainText('1 selected')

    await bulkBar(page).getByRole('button', { name: 'Add tag' }).click()
    const popover = page.locator('.bulk-popover')
    await page.getByRole('option', { name: tagNames[1] }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('listbox')).toBeHidden()
    await popover.getByRole('button', { name: 'Apply' }).click()
    await expect(bulkBar(page)).toBeHidden()

    const stored = await request.get(`/api/document/${id}`)
    await expectResponseOk(stored, 'read the document back')
    const tags = ((await stored.json()) as { tags: Array<{ id: string }> }).tags.map((tag) => tag.id)
    expect(tags.sort()).toEqual([...tagIds].sort())
  })
}
