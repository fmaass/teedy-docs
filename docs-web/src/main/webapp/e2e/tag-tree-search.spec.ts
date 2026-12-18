import { test, expect } from './fixtures'
import type { APIRequestContext } from '@playwright/test'
import { uniqueTag, deleteTagApi, gotoDocumentList, tagTreePanel, isMobileViewport } from './helpers'

// #323: the document list's tag tree gets the type-ahead filter the tag management page
// already has, so a tag nested under a collapsed parent is found by typing its name
// instead of expanding branches one by one. Runs unchanged on desktop (side panel) and
// mobile (the tree lives in the navigation Drawer, which a pick closes).

async function apiCreateTag(request: APIRequestContext, name: string, parent?: string): Promise<string> {
  const form: Record<string, string> = { name, color: '#3399cc' }
  if (parent) form.parent = parent
  const res = await request.put('/api/tag', { form })
  expect(res.ok(), `create tag ${name}`).toBeTruthy()
  return (await res.json()).id as string
}

test('the sidebar tag filter finds a nested tag and applies it on click', async ({ page, cleanup }) => {
  const parent = uniqueTag('tsp')
  const child = uniqueTag('tsc')
  const parentId = await apiCreateTag(page.request, parent)
  let childId: string | undefined
  // One step, child first: cleanup runs FIFO, and the parent must be registered before the
  // child exists so a failed child create still removes it.
  cleanup.defer('delete the nested child tag, then its parent', async () => {
    if (childId) await deleteTagApi(page.request, childId)
    await deleteTagApi(page.request, parentId)
  })
  childId = await apiCreateTag(page.request, child, parentId)

  await gotoDocumentList(page)
  const tree = await tagTreePanel(page)
  const childNode = tree.getByRole('button', { name: child })

  // Nothing is selected, so the parent renders collapsed and hides the child.
  await expect(tree.getByRole('button', { name: parent })).toBeVisible()
  await expect(childNode).toHaveCount(0)

  const box = tree.getByRole('textbox', { name: 'Filter tags' })
  await box.fill(`${child}-no-such-tag`)
  await expect(tree.getByText('No matching tags', { exact: true })).toBeVisible()

  await box.fill(child)
  await expect(childNode).toBeVisible()
  await expect(tree.getByRole('button', { name: parent })).toBeVisible()

  await childNode.click()
  await expect(page).toHaveURL(new RegExp(`[?&]tags=${childId}`))
  if (isMobileViewport(page)) {
    // A pick closes the Drawer, as for any tag selected there.
    await expect(page.getByRole('dialog').filter({ has: page.locator('.mobile-panel-body') })).toBeHidden()
  }

  // With the query gone the full tree is back, and the picked tag stays in view because
  // its ancestors are now expanded.
  const after = await tagTreePanel(page)
  await after.getByRole('textbox', { name: 'Filter tags' }).fill('')
  await expect(after.getByRole('button', { name: child })).toBeVisible()
  await expect(after.getByRole('button', { name: child })).toHaveAttribute('aria-pressed', 'true')
})
