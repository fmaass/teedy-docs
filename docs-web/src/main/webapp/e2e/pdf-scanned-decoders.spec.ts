import { test, expect, type APIRequestContext, type Locator } from './fixtures'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { unique, deleteDocApi, gotoRouteReady, openFileList, ROUTE_ROOT } from './helpers'

// #340 — scanner PDFs store their page images as JPEG 2000 and JBIG2 / CCITT G4. pdf.js decodes
// those with decoders it loads from `wasmUrl` at render time (WebAssembly, or a JS fallback); when
// the app does not serve them the images render as nothing and the page stays WHITE with no error,
// so "a canvas exists" proves nothing here. The fixture paints one solid square per decoder (red
// JPX, blue JBIG2, green CCITT) plus a composed square the way Acrobat layers a scan: a purple JPX
// masked by JBIG2 to its left half over a yellow JPX background (see scanned-jpx-jbig2.py). Every
// render path is checked by sampling fixed points in each.

const here = dirname(fileURLToPath(import.meta.url))
const scanned = {
  name: 'scanned.pdf',
  mimeType: 'application/pdf',
  path: resolve(here, 'fixtures/scanned-jpx-jbig2.pdf'),
}

// The fixture page is 400x100 pt; every sample is at y = 50. x = 50 / 150 / 250 are the single-
// decoder squares; x = 330 is the masked-in foreground and x = 370 the background showing through.
const SAMPLE_X = [50 / 400, 150 / 400, 250 / 400, 330 / 400, 370 / 400]
const EXPECTED = ['red', 'blue', 'green', 'purple', 'yellow']

async function seedScannedDoc(request: APIRequestContext, title: string): Promise<string> {
  const docRes = await request.put('/api/document', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: new URLSearchParams([['title', title], ['language', 'eng']]).toString(),
  })
  const id = (await docRes.json()).id as string
  const fileRes = await request.put('/api/file', {
    multipart: { id, file: { name: scanned.name, mimeType: scanned.mimeType, buffer: readFileSync(scanned.path) } },
  })
  expect(fileRes.ok(), 'fixture upload must succeed').toBeTruthy()
  return id
}

/** The colour name at each sample point, or the raw RGBA when it is none of the expected ones. */
function sampleColours(canvas: Locator): Promise<string[]> {
  return canvas.evaluate((el: HTMLCanvasElement, xs: number[]) => {
    if (!el.width || !el.height) return ['unallocated']
    const ctx = el.getContext('2d')
    if (!ctx) return ['no-context']
    const y = Math.floor(el.height / 2)
    return xs.map((fx) => {
      const [r, g, b, a] = ctx.getImageData(Math.floor(el.width * fx), y, 1, 1).data
      if (r > 150 && g < 80 && b < 80) return 'red'
      if (b > 150 && r < 80 && g < 80) return 'blue'
      if (g > 100 && r < 80 && b < 80) return 'green'
      if (b > 120 && r > 80 && g < 80) return 'purple'
      if (r > 180 && g > 160 && b < 80) return 'yellow'
      return `rgba(${r},${g},${b},${a})`
    })
  }, SAMPLE_X)
}

async function expectDecodedSquares(canvas: Locator): Promise<void> {
  await expect(canvas).toBeVisible()
  await expect
    .poll(() => sampleColours(canvas), {
      message: 'every image decoder must paint its region (white means a decoder never loaded)',
      timeout: 20_000,
    })
    .toEqual(EXPECTED)
}

test('the document viewer paints JPX, JBIG2 and CCITT images of a scanned PDF', async ({ page, cleanup }) => {
  const id = await seedScannedDoc(page.request, unique('scan-view'))
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))

  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await expectDecodedSquares(page.locator('.pdf-preview-media .pdf-viewer canvas').first())
})

test('the page organizer thumbnail paints the scanned images too', async ({ page, cleanup }) => {
  const id = await seedScannedDoc(page.request, unique('scan-org'))
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))

  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  // The launcher lives on the list row, as in pdf-organizer.spec.
  await openFileList(page)
  const editPages = page.getByRole('button', { name: 'Edit pages' })
  await editPages.scrollIntoViewIfNeeded()
  await editPages.click()
  const dialog = page.getByRole('dialog', { name: /Edit pages/ })
  await expect(dialog.locator('.pdf-page-card')).toHaveCount(1)
  await expectDecodedSquares(dialog.locator('.pdf-page-card canvas').first())
})

test('an anonymous share preview paints the scanned images', async ({ page, browser, cleanup }) => {
  const title = unique('scan-share')
  const id = await seedScannedDoc(page.request, title)
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))
  const shareRes = await page.request.put('/api/share', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: new URLSearchParams([['id', id]]).toString(),
  })
  expect(shareRes.ok(), 'share creation must succeed').toBeTruthy()
  const shareId = (await shareRes.json()).id as string

  const anonCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the anonymous context', () => anonCtx.close())
  const anon = await anonCtx.newPage()
  await gotoRouteReady(anon, `/#/share/${id}/${shareId}`, ROUTE_ROOT.shareView)
  await expect(anon.getByRole('heading', { name: title })).toBeVisible()
  await anon.locator('.share-file-card').first().click()
  await expectDecodedSquares(anon.getByRole('dialog').locator('.pdf-viewer canvas').first())
})
