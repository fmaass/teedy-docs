import { test, expect, type APIRequestContext, type Page } from './fixtures'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { unique, ROUTE_ROOT, gotoRouteReady, isMobileViewport, deleteDocApi } from './helpers'

// The document view's header action row (favourite star, Download, Edit, Duplicate, Delete).
// At phone widths the row used to stay on one unwrappable line pushed to the right edge, so
// its overflow spilled off the START side: Download sat at x ≈ -120 px, unreachable, while
// the red Delete was the most prominent action left on screen.
//
// SHARED spec: under the `mobile` project it pins 360 and 390 px (the narrowest common phones
// and the reported width); under `desktop` it pins tablet-portrait widths, both in every shipped
// locale, and guards that a 1280 px header still shows all four labelled buttons in one row
// beside the title.

const TOL = 1

interface Box {
  x: number
  y: number
  width: number
  height: number
}

interface ActionGeom {
  name: string
  box: Box
  // Where the label glyphs are actually painted (Range rects), so a label hidden by
  // clipping or by a zero-size box reads as "not shown" rather than by its DOM text.
  labelRects: Box[]
}

const here = dirname(fileURLToPath(import.meta.url))
const png = resolve(here, 'fixtures/pixel.png')

// One file is enough for the Download link to render (it is v-if'd on a served file).
async function seedOneFileDoc(request: APIRequestContext, title: string): Promise<string> {
  const docRes = await request.put('/api/document', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: new URLSearchParams([['title', title], ['language', 'eng']]).toString(),
  })
  expect(docRes.ok(), 'seed document created').toBe(true)
  const id = (await docRes.json()).id as string
  const fileRes = await request.put('/api/file', {
    multipart: { id, file: { name: 'one.png', mimeType: 'image/png', buffer: readFileSync(png) } },
  })
  expect(fileRes.ok(), 'seed file attached').toBe(true)
  // Download renders from the document's served cover pointer, which lags the upload while
  // the file is processed; opening the view before it lands renders a header without Download.
  await expect
    .poll(async () => (await (await request.get(`/api/document/${id}`)).json()).file_id ?? null, {
      message: 'seed document exposes its served file',
    })
    .not.toBeNull()
  return id
}

async function measureActions(page: Page): Promise<ActionGeom[]> {
  const row = page.locator('.doc-header-actions')
  await expect(row.getByRole('link', { name: /./ }).first()).toBeVisible()
  return row.evaluate((el) => {
    const toBox = (r: DOMRect) => ({ x: r.x, y: r.y, width: r.width, height: r.height })
    return Array.from(el.children).map((child) => {
      const label = child.querySelector('.p-button-label')
      const rects: { x: number; y: number; width: number; height: number }[] = []
      if (label) {
        const range = document.createRange()
        range.selectNodeContents(label)
        for (const r of Array.from(range.getClientRects())) {
          if (r.width > 0 && r.height > 0) rects.push(toBox(r))
        }
      }
      return {
        name: (child.getAttribute('aria-label') ?? label?.textContent ?? child.className).trim(),
        box: toBox(child.getBoundingClientRect()),
        labelRects: rects,
      }
    })
  })
}

function labelShownInside(a: ActionGeom): boolean {
  return (
    a.labelRects.length > 0 &&
    a.labelRects.every(
      (r) =>
        r.x >= a.box.x - TOL &&
        r.x + r.width <= a.box.x + a.box.width + TOL &&
        r.y >= a.box.y - TOL &&
        r.y + r.height <= a.box.y + a.box.height + TOL,
    )
  )
}

// Every shipped locale, read from the same catalogues the app loads: the longest labels
// (Greek "Duplicate" is three times the English) are what break a row that fits in English.
const LOCALES = ['en', 'de', 'el', 'es', 'fr', 'it', 'pl', 'pt', 'ru', 'sq_AL', 'zh_CN', 'zh_TW'] as const
type Locale = (typeof LOCALES)[number]
const localeDir = resolve(here, '../src/locale')

function labelsFor(locale: Locale) {
  const cat = JSON.parse(readFileSync(resolve(localeDir, `${locale}.json`), 'utf8')) as Record<string, unknown>
  const pick = (k: string) => {
    const v = cat[k]
    if (typeof v !== 'string' || !v) throw new Error(`${locale}.json has no top-level "${k}" label`)
    return v
  }
  return { download: pick('download'), edit: pick('edit'), duplicate: pick('duplicate'), delete: pick('delete') }
}

async function openSeededDoc(
  page: Page,
  request: APIRequestContext,
  cleanup: { defer: (label: string, fn: () => unknown) => void },
  width: number,
  locale: Locale,
) {
  const id = await seedOneFileDoc(request, unique('E2E header actions'))
  cleanup.defer(`delete header-actions document ${id}`, () => deleteDocApi(request, id))
  await page.setViewportSize({ width, height: 1000 })
  await page.addInitScript((loc) => localStorage.setItem('teedy-locale', loc), locale)
  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
}

// Shared by every width: all five header items are painted and lie inside the viewport.
async function expectAllOnScreen(page: Page, width: number): Promise<ActionGeom[]> {
  const star = page.locator('.doc-header-actions .favorite-star')
  await expect(star, 'favourite star rendered').toBeVisible()
  const actions = await measureActions(page)
  expect(actions.length, 'star + four actions').toBe(5)
  expect(actions[0].box.width, 'favourite star has a non-zero width').toBeGreaterThan(0)
  for (const a of actions) {
    expect(a.box.x, `${a.name} left edge on screen`).toBeGreaterThanOrEqual(-TOL)
    expect(a.box.x + a.box.width, `${a.name} right edge on screen`).toBeLessThanOrEqual(width + TOL)
  }
  return actions
}

test.describe('document header actions', () => {
  for (const width of [360, 390]) {
    for (const locale of LOCALES) {
      test(`${width} px, ${locale}: every action is on screen and Delete is not the most prominent`, async ({
        page,
        request,
        cleanup,
      }) => {
        test.skip(!isMobileViewport(page), 'phone-width gate; wider headers are covered below')
        await openSeededDoc(page, request, cleanup, width, locale)

        const L = labelsFor(locale)
        const row = page.locator('.doc-header-actions')
        // Every action stays reachable by its accessible name (the existing specs and
        // assistive tech both find them by role + name).
        await expect(row.getByRole('link', { name: L.download, exact: true })).toBeVisible()
        for (const name of [L.edit, L.duplicate, L.delete]) {
          await expect(row.getByRole('button', { name, exact: true })).toBeVisible()
        }

        const actions = await expectAllOnScreen(page, width)
        const byName = (n: string) => {
          const hit = actions.find((a) => a.name === n)
          expect(hit, `action "${n}" measured`).toBeDefined()
          return hit!
        }
        const download = byName(L.download)
        const edit = byName(L.edit)
        const del = byName(L.delete)
        expect(labelShownInside(download), 'Download shows its label in full').toBe(true)
        expect(labelShownInside(edit), 'Edit shows its label in full').toBe(true)
        // Delete is reduced to its icon at phone widths: still a labelled control for
        // assistive tech (asserted by name above), but no longer the widest red target.
        expect(del.labelRects.length, 'Delete paints no visible label at phone width').toBe(0)
        expect(del.box.width, 'Delete is narrower than Download').toBeLessThan(download.box.width)
        // Reading order: Download leads, Delete comes last.
        const order = [...actions].sort((a, b) =>
          Math.abs(a.box.y - b.box.y) > TOL ? a.box.y - b.box.y : a.box.x - b.box.x,
        )
        expect(order.at(-1)?.name, 'Delete is the last action in reading order').toBe(L.delete)
        const firstLabelled = order.find((a) => a.name !== actions[0].name)
        expect(firstLabelled?.name, 'Download is the first labelled action').toBe(L.download)
      })
    }
  }

  // Tablet portrait sits just above the phone breakpoint, where the header is back to a
  // title-beside-actions row.
  for (const width of [641, 768]) {
    for (const locale of LOCALES) {
      test(`${width} px, ${locale}: every action is on screen`, async ({ page, request, cleanup }) => {
        test.skip(isMobileViewport(page), 'tablet widths are pinned from the desktop project')
        await openSeededDoc(page, request, cleanup, width, locale)
        await expectAllOnScreen(page, width)
      })
    }
  }

  for (const locale of ['en', 'de'] as const) {
    test(`1280 px, ${locale}: the four labelled actions share one row with the title`, async ({
      page,
      request,
      cleanup,
    }) => {
      test.skip(isMobileViewport(page), 'desktop layout guard')
      await openSeededDoc(page, request, cleanup, 1280, locale)
      const L = labelsFor(locale)
      const actions = await expectAllOnScreen(page, 1280)
      const labelled = actions.filter((a) => a.labelRects.length > 0)
      expect(labelled.map((a) => a.name)).toEqual([L.download, L.edit, L.duplicate, L.delete])
      for (const a of labelled) {
        expect(labelShownInside(a), `${a.name} shows its label in full`).toBe(true)
        expect(Math.abs(a.box.y - labelled[0].box.y), `${a.name} shares the row's top`).toBeLessThanOrEqual(TOL)
      }
      // The action group sits beside the title block, not wrapped under it.
      const group = await page.locator('.doc-header-actions').boundingBox()
      const main = await page.locator('.doc-header-main').boundingBox()
      expect(group && main, 'header blocks measured').toBeTruthy()
      expect(group!.y, 'actions start above the title block bottom').toBeLessThan(main!.y + main!.height)
      expect(main!.y, 'title block starts above the actions bottom').toBeLessThan(group!.y + group!.height)
      expect(group!.x, 'actions sit to the right of the title block').toBeGreaterThanOrEqual(main!.x + main!.width - TOL)
    })
  }
})
