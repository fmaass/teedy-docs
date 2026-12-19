import { test, expect } from './fixtures'
import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { type Locator, type Page, type Route } from '@playwright/test'
import {
  unique,
  createDocument,
  confirmDanger,
  openFileList,
  ROUTE_ROOT,
  gotoRouteReady,
  gotoDocumentList,
  deleteDocApi,
  chooseFileAction,
} from './helpers'

const here = dirname(fileURLToPath(import.meta.url))
const txtFixture = resolve(here, 'fixtures/sample.txt')
// 60x20: its real thumbnail keeps that aspect, while the stand-in the server answers with before
// processing finishes is a square 256x256 PNG — so "not square" tells the real thumbnail apart.
const widePng = resolve(here, 'fixtures/wide.png')

// Upload a file to a document, see it listed, then remove it. OCR-dependent
// assertions are intentionally avoided (OCR is async/slow) — we only assert the
// file appears in the file list and can be removed.

test('upload a file to a document, see it listed, and remove it', async ({ page }) => {
  const title = unique('files')
  const { id } = await createDocument(page, title)

  // The document-view Files tab hosts the advanced FileUpload dropzone (auto
  // customUpload — files upload immediately on selection).
  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)

  // Drive the hidden <input type=file> directly (robust vs. the styled dropzone).
  await page.locator('.p-fileupload-advanced input[type="file"]').setInputFiles(txtFixture)
  await expect(page.getByText('Files uploaded').first()).toBeVisible()

  // Switch to the enriched list (grid is the default) and see the file listed.
  await openFileList(page)
  const fileName = page.locator('.file-list-section .file-name-text', { hasText: 'sample.txt' })
  await expect(fileName).toBeVisible()

  // Remove it: the last entry of the row's menu + confirm; the file leaves the list.
  await chooseFileAction(page.locator('.file-data-table tbody tr', { hasText: 'sample.txt' }), 'Remove file')
  await confirmDanger(page)
  await expect(page.locator('.file-list-section .file-name-text', { hasText: 'sample.txt' })).toHaveCount(0)

  // Cleanup the document.
  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await confirmDanger(page)
})

// #343. Every step below is a same-document hash navigation: the marker set on window survives
// only if the SPA was never reloaded, which is the condition the report is about — a reload
// always showed the thumbnail.
async function markNoReload(page: Page): Promise<void> {
  await page.evaluate(() => {
    ;(window as unknown as { __noReload343?: boolean }).__noReload343 = true
  })
}

async function expectNotReloaded(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => (window as unknown as { __noReload343?: boolean }).__noReload343 === true),
    'the page was never reloaded (window marker survived)',
  ).toBe(true)
}

// Upload, and leave as soon as the app reports the upload done — the way a user clicks back to the
// list right after the toast. The document's served file is recorded on the server
// asynchronously AFTER the upload request returns (#199), so the list may first load the row
// without it; the app has to catch up on its own once the server does.
async function uploadWidePng(page: Page, id: string): Promise<void> {
  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await page.locator('.p-fileupload-advanced input[type="file"]').setInputFiles(widePng)
  await expect(page.getByText('Files uploaded').first()).toBeVisible()
}

function rasterState(img: Locator): Promise<string> {
  return img.evaluate((el: HTMLImageElement) => {
    const size = `${el.naturalWidth}x${el.naturalHeight}`
    if (!el.complete || el.naturalWidth === 0) return `not loaded (${size})`
    if (el.naturalWidth === el.naturalHeight) return 'square stand-in'
    return 'real raster'
  })
}

// The row's thumbnail must be an image that actually LOADED and is the real raster, not the
// square stand-in. The poll stays inside the default expect timeout, far below the 30 s query
// staleTime, so a stale cached row cannot age into a pass.
async function expectRowThumbnail(page: Page, title: string): Promise<void> {
  const row = page.locator('.doc-table tbody tr', { hasText: title })
  await expect(row, `the new document "${title}" is listed`).toBeVisible()
  const img = row.locator('.doc-thumb img')
  await expect(img, 'the row renders a thumbnail <img> (its list entry carries a file_id)').toBeVisible()
  await expect
    .poll(() => rasterState(img), {
      message: 'the row thumbnail loaded as the real (non-square) raster, not the 256x256 stand-in',
    })
    .toBe('real raster')
  const naturalWidth = await img.evaluate((el: HTMLImageElement) => el.naturalWidth)
  expect(naturalWidth, 'the row thumbnail decoded (naturalWidth > 0)').toBeGreaterThan(0)
}

test('#343: a new document shows its thumbnail in the list after an upload, without a reload', async ({
  page,
  cleanup,
}) => {
  await gotoDocumentList(page)
  await markNoReload(page)

  const { id, title } = await createDocument(page, unique('list-thumb'))
  cleanup.defer('purge the created document', () => deleteDocApi(page.request, id))

  // Back on the list right after creating it: the row is there, still without a file. This list
  // visit is what the report hinges on — it caches the file-less row for the query staleTime.
  await gotoDocumentList(page)
  const row = page.locator('.doc-table tbody tr', { hasText: title })
  await expect(row.locator('.doc-thumb .pi-file'), 'the fresh, file-less row shows the file icon').toBeVisible()

  await uploadWidePng(page, id)
  await gotoDocumentList(page)

  await expectRowThumbnail(page, title)
  await expectNotReloaded(page)
})

// The server records a document's served file asynchronously after the upload request returns
// (#199); on a fast host it is usually done before the list asks, so the race #343 is about would
// only show up now and then. This holds it open deterministically: from before the upload until
// POINTER_LAG_MS after the app reported it done, every read of this document and every list row
// for it reports no served file — what a slower server answers. The upload request itself is left
// untouched. Past the window the real answers flow through, so the thumbnail can only appear if
// the app goes back to the server for a fresh list on its own.
const POINTER_LAG_MS = 800

async function lagServedPointer(
  page: Page,
  id: string,
): Promise<{ releaseAfterLag: () => void; hiddenListRows: () => number }> {
  let lagUntil = Number.POSITIVE_INFINITY
  let hiddenListRows = 0
  await page.route(/\/api\/document\/(list|[^/?]+)(\?|$)/, async (route: Route) => {
    const url = new URL(route.request().url())
    const isList = url.pathname.endsWith('/api/document/list')
    const isThisDocument = url.pathname.endsWith(`/api/document/${id}`)
    if (route.request().method() !== 'GET' || (!isList && !isThisDocument) || Date.now() >= lagUntil) {
      return route.continue()
    }
    const response = await route.fetch()
    const body = await response.json()
    if (isList) {
      for (const row of body.documents ?? []) {
        if (row.id === id) {
          row.file_id = null
          hiddenListRows++
        }
      }
    } else {
      body.file_id = null
    }
    await route.fulfill({ response, json: body })
  })
  return {
    releaseAfterLag: () => {
      lagUntil = Date.now() + POINTER_LAG_MS
    },
    hiddenListRows: () => hiddenListRows,
  }
}

test('#343: leaving a new document the moment its upload returns still shows the thumbnail in the list', async ({
  page,
  cleanup,
}) => {
  await gotoDocumentList(page)
  await markNoReload(page)

  const { id, title } = await createDocument(page, unique('list-thumb-fast'))
  cleanup.defer('purge the created document', () => deleteDocApi(page.request, id))

  const lag = await lagServedPointer(page, id)
  await uploadWidePng(page, id)
  lag.releaseAfterLag()
  await gotoDocumentList(page)

  await expectRowThumbnail(page, title)
  // Not vacuous: the list really did load this row without its file first.
  expect(lag.hiddenListRows(), 'the list first saw the row without its served file').toBeGreaterThan(0)
  await expectNotReloaded(page)
})

// The thumbnail is generated asynchronously too, and until it exists the server answers the thumb
// (and web) URL with its square stand-in at 200 — under the SAME url it later serves the real
// raster from. On a slow host the first request lands inside that window, and the browser keeps
// re-using that stand-in for the url without asking again. This holds generation open for several
// seconds, deterministically: for this document's files, every thumb/web request answers with the
// server's own stand-in bytes and headers, and every read that carries the files' processing flag
// reports them processing — exactly what a slow server answers. Once the hold ends the real
// answers flow through, so the real raster can only appear if the app asks for it again.
const GENERATION_MS = 4000
const standIn = {
  thumb: readFileSync(resolve(here, '../../resources/image/file-thumb.png')),
  web: readFileSync(resolve(here, '../../resources/image/file-web.png')),
}

async function holdThumbnailGeneration(
  page: Page,
  id: string,
): Promise<{ endAfter: (ms: number) => Promise<void>; standInsServed: () => number }> {
  let holding = true
  let standInsServed = 0
  const fileIds = new Set<string>()
  const remember = (fileId: unknown) => {
    if (typeof fileId === 'string' && fileId) fileIds.add(fileId)
  }
  await page.route(/\/api\/(document|file)\/[^/?]+(\?|$)/, async (route: Route) => {
    const url = new URL(route.request().url())
    const isDetail = url.pathname.endsWith(`/api/document/${id}`)
    const isList = url.pathname.endsWith('/api/document/list')
    const isFileList = url.pathname.endsWith('/api/file/list') && url.searchParams.get('id') === id
    if (!holding || route.request().method() !== 'GET' || (!isDetail && !isList && !isFileList)) {
      return route.continue()
    }
    const response = await route.fetch()
    const body = await response.json()
    if (isList) {
      for (const row of body.documents ?? []) if (row.id === id) remember(row.file_id)
    } else {
      remember(body.file_id)
      for (const file of body.files ?? []) {
        remember(file.id)
        if (holding) file.processing = true
      }
    }
    await route.fulfill({ response, json: body })
  })
  await page.route(/\/api\/file\/[^/?]+\/data\?/, async (route: Route) => {
    const url = new URL(route.request().url())
    const fileId = url.pathname.split('/').at(-2) ?? ''
    const size = url.searchParams.get('size')
    if (!holding || !fileIds.has(fileId) || (size !== 'thumb' && size !== 'web')) return route.continue()
    standInsServed++
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'cache-control': 'no-store, must-revalidate', expires: '0' },
      body: standIn[size],
    })
  })
  return {
    endAfter: (ms: number) =>
      new Promise<void>((done) =>
        setTimeout(() => {
          holding = false
          done()
        }, ms),
      ),
    standInsServed: () => standInsServed,
  }
}

test('#343: a thumbnail generated late replaces the stand-in in the list, without a reload', async ({
  page,
  cleanup,
}) => {
  await gotoDocumentList(page)
  await markNoReload(page)

  const { id, title } = await createDocument(page, unique('list-thumb-late'))
  cleanup.defer('purge the created document', () => deleteDocApi(page.request, id))

  const hold = await holdThumbnailGeneration(page, id)
  await uploadWidePng(page, id)
  await gotoDocumentList(page)

  // Not vacuous: the list really did draw the stand-in while the thumbnail was being generated.
  const img = page.locator('.doc-table tbody tr', { hasText: title }).locator('.doc-thumb img')
  await expect.poll(() => rasterState(img), { message: 'the row first shows the stand-in' }).toBe('square stand-in')
  await hold.endAfter(GENERATION_MS)

  await expectRowThumbnail(page, title)
  expect(hold.standInsServed(), 'the stand-in was served for the new file').toBeGreaterThan(0)
  await expectNotReloaded(page)
})

test('#343: a thumbnail generated late replaces the stand-in on the document cover, without a reload', async ({
  page,
  cleanup,
}) => {
  await gotoDocumentList(page)
  await markNoReload(page)

  const { id, title } = await createDocument(page, unique('cover-thumb-late'))
  cleanup.defer('purge the created document', () => deleteDocApi(page.request, id))

  const hold = await holdThumbnailGeneration(page, id)
  await uploadWidePng(page, id)

  const cover = page.locator('.doc-header-thumb img')
  await expect.poll(() => rasterState(cover), { message: 'the cover first shows the stand-in' }).toBe('square stand-in')
  await hold.endAfter(GENERATION_MS)

  await expect
    .poll(() => rasterState(cover), { message: 'the cover replaced the stand-in with the real raster' })
    .toBe('real raster')
  // The list opened afterwards must not fall back to the stand-in this page already decoded.
  await gotoDocumentList(page)
  await expectRowThumbnail(page, title)
  expect(hold.standInsServed(), 'the stand-in was served for the new file').toBeGreaterThan(0)
  await expectNotReloaded(page)
})
