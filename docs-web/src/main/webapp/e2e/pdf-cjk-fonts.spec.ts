import { test, expect, type APIRequestContext, type Locator } from './fixtures'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { unique, deleteDocApi, gotoRouteReady, ROUTE_ROOT } from './helpers'

// A PDF may name a Chinese, Japanese or Korean font without containing it. pdf.js then needs the CMaps
// it loads from `cMapUrl` at render time; when the app does not serve them it draws nothing for such
// text and reports no error. The fixture holds only U+4E09 (three horizontal strokes, left half) and
// U+5DDD (three vertical strokes, right half), see cjk-not-embedded.py. The viewer draws on a canvas
// without a text layer, so the test counts strokes: none means the CMaps are missing, and other counts
// mean an empty box or a wrong character. The machine needs a font with these two characters;
// `playwright install --with-deps` and the Playwright images bring one.

const here = dirname(fileURLToPath(import.meta.url))
const FIXTURE = resolve(here, 'fixtures/cjk-not-embedded.pdf')

async function seedCjkDoc(request: APIRequestContext, title: string): Promise<string> {
  const docRes = await request.put('/api/document', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: new URLSearchParams([['title', title], ['language', 'eng']]).toString(),
  })
  const id = (await docRes.json()).id as string
  const fileRes = await request.put('/api/file', {
    multipart: { id, file: { name: 'cjk.pdf', mimeType: 'application/pdf', buffer: readFileSync(FIXTURE) } },
  })
  expect(fileRes.ok(), 'fixture upload must succeed').toBeTruthy()
  return id
}

/** Strokes crossed going down the middle of the left half, and across the middle of the right half. */
function countStrokes(canvas: Locator): Promise<{ left: number; right: number } | null> {
  return canvas.evaluate((el: HTMLCanvasElement) => {
    const ctx = el.getContext('2d')
    if (!ctx || !el.width || !el.height) return null
    const strokes = (x: number, y: number, w: number, h: number) => {
      const { data } = ctx.getImageData(x, y, w, h)
      let count = 0
      let wasInk = false
      for (let i = 0; i < data.length; i += 4) {
        const isInk = data[i] < 128 && data[i + 3] > 128
        if (isInk && !wasInk) count++
        wasInk = isInk
      }
      return count
    }
    const halfWidth = Math.floor(el.width / 2)
    return {
      left: strokes(Math.floor(el.width / 4), 0, 1, el.height),
      right: strokes(halfWidth, Math.floor(el.height / 2), halfWidth, 1),
    }
  })
}

test('the document viewer draws text in a Japanese font that is not in the PDF', async ({ page, cleanup }) => {
  const id = await seedCjkDoc(page.request, unique('cjk-view'))
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))

  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  const canvas = page.locator('.pdf-preview-media .pdf-viewer canvas').first()
  await expect(canvas).toBeVisible()
  await expect
    .poll(() => countStrokes(canvas), {
      message: 'three strokes per character (0 means the text was not drawn at all)',
      timeout: 20_000,
    })
    .toEqual({ left: 3, right: 3 })
})
