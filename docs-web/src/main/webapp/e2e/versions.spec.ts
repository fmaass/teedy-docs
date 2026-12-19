import { test, expect } from './fixtures'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { unique, createDocument, openFileList, deleteDocApi, ROUTE_ROOT, gotoRouteReady, confirmDanger, chooseFileAction } from './helpers'

const here = dirname(fileURLToPath(import.meta.url))
const v1 = resolve(here, 'fixtures/sample.txt')
const v2 = resolve(here, 'fixtures/sample-v2.txt')

// File version history. Teedy creates a NEW version when a file is uploaded with an
// explicit `previousFileId` (FileResource.add) — a "replace with new version" flow.
// This spec covers the history dialog opening and listing the current version (v1)
// with the hint a writer sees. The multi-version path (uploading v2 through
// the #117 "Upload new version" UI and asserting v1 + v2) is covered end-to-end in
// revision-upload.spec.ts.

test('the version-history dialog opens and lists the current version', async ({ page, cleanup }) => {
  const title = unique('ver')
  const { id } = await createDocument(page, title)
  // Cleanup the document (runs even if an assertion below fails).
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))

  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await page.locator('.p-fileupload-advanced input[type="file"]').setInputFiles(v1)
  await expect(page.getByText('Files uploaded').first()).toBeVisible()
  // Version history lives in the list's per-file action menu.
  await openFileList(page)
  await expect(page.locator('.file-list-section .file-name-text', { hasText: 'sample.txt' })).toBeVisible()

  await chooseFileAction(page.locator('.file-data-table tbody tr', { hasText: 'sample.txt' }), 'Version history')

  const dialog = page.getByRole('dialog', { name: /Version history/ })
  await expect(dialog).toBeVisible()
  // The suite runs as admin, a writer: the hint says older versions can be deleted, and the
  // read-only wording (kept for viewers without write access) must not be shown to them.
  await expect(dialog.getByText(/an older version can be deleted, but not edited/)).toBeVisible()
  await expect(dialog.getByText(/read-only/i)).toHaveCount(0)
  await expect(dialog.getByText('v1')).toBeVisible()

  // The footer "Close" button (a text button, distinct from the header X icon).
  await dialog.locator('.p-dialog-footer').getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toBeHidden()
})

// The "add a second file version" flow (uploading v2 so history lists v1 + v2) is now
// wired in the SPA (#117 "Upload new version") and is verified end-to-end — including
// the upload-bar name-conflict "add as new version" path — in revision-upload.spec.ts.

// #344: an older version can be deleted from the history dialog; the file itself (its
// newer version) stays and still downloads.
test('an older version can be deleted from the version-history dialog', async ({ page, cleanup }) => {
  const title = unique('verdel')
  const { id } = await createDocument(page, title)
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))

  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await page.locator('.p-fileupload-advanced input[type="file"]').setInputFiles(v1)
  await expect(page.getByText('Files uploaded').first()).toBeVisible()
  await openFileList(page)
  await chooseFileAction(page.locator('.file-data-table tbody tr', { hasText: 'sample.txt' }), 'Version history')
  const dialog = page.getByRole('dialog', { name: /Version history/ })
  await expect(dialog).toBeVisible()

  await dialog.locator('input.upload-version-input').setInputFiles({
    name: 'sample.txt', mimeType: 'text/plain', buffer: readFileSync(v2),
  })
  const rows = dialog.locator('tbody tr')
  await expect(rows).toHaveCount(2)

  await rows.filter({ hasText: 'v1' }).getByRole('button', { name: 'Delete this version' }).click()
  await confirmDanger(page)

  await expect(page.getByText('Version deleted').first()).toBeVisible()
  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('v2')
  // With one version left there is nothing to delete here — the ordinary file delete owns that.
  await expect(dialog.getByRole('button', { name: 'Delete this version' })).toHaveCount(0)

  // The surviving version still downloads, and it is the v2 content, read back from the server.
  const href = await rows.first().locator('a').getAttribute('href')
  expect(href).toBeTruthy()
  // The link is relative to the app's base path, as the browser would resolve it.
  const res = await page.request.get(new URL(href!, page.url()).toString())
  expect(res.status()).toBe(200)
  expect(await res.text()).toBe(readFileSync(v2, 'utf8'))
  // The document still carries exactly one file — the version delete did not remove the file.
  const list = await page.request.get(`/api/file/list?id=${id}`)
  expect(((await list.json()).files as unknown[]).length).toBe(1)
})
