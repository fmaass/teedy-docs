import { test, expect, type APIRequestContext, type Page, type Locator } from './fixtures'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import {
  unique,
  login,
  openFileList,
  deleteDocApi,
  deleteUserApi,
  ROUTE_ROOT,
  gotoRouteReady,
  SHELL_PARTS,
  openFileMenu,
} from './helpers'

// #196 + #170 + #192 — the file panel's ROW/CARD GEOMETRY, measured against the running app.
//
// Each file shows three controls: Open, Download, and a button for the menu that holds the other actions.
// This spec is the standing gate for that row. It asserts, at 360px, 393px and desktop, for a writable
// PDF, a writable file of another kind and a read-only file: no horizontal page overflow, the name column
// at or above its 8rem floor with a name that does not fit genuinely ellipsized, the three controls on one
// line and painted inside both the row and the viewport, and — the property the earlier revert
// (`bee6cfda`) missed — that they take a REAL interaction: the menu opens completely inside the viewport,
// its last entry is clicked (Remove file, opening the danger confirm), and Download really downloads.
//
// Three surfaces, not one:
//   * the LIST rows at 360 / 393 / 1280 (the historical case);
//   * the LIST row with the optional Uploader column ENABLED, across the 1024–1440 band.
//     `.doc-view` caps the page content at 960px, so a wider window buys no room at all —
//     which is why that band is asserted at both ends: if it passed only because 1440px is
//     wide, the cap would have been misread;
//   * the GRID cards at 360 / 393. A tile is ~336px wide at 360px (and no wider on a big screen — the
//     grid is `auto-fill, minmax(280px, 1fr)` inside a 960px-capped page), and its action row is a flex
//     row, so controls that do not fit there do not overflow, which something else would catch: they
//     SHRINK. So the card test measures the painted WIDTH of each control, not only its containment.
//
// It also asserts the page-flow half of #196: a >100-file document renders EVERY row and
// never grows an inner scroll container, at both viewports.

const here = dirname(fileURLToPath(import.meta.url))
const txt = resolve(here, 'fixtures/sample.txt')
const pdf = resolve(here, 'fixtures/sample.pdf')

// Longer than the 960px the page gives to a whole row, so that the name overflows its column at every
// tested width. The server keeps up to 200 characters.
const LONG_NAME = 'a-really-extremely-long-file-name-that-must-ellipsize-'.repeat(3)
const LONG_PDF = `${LONG_NAME}invoice.pdf`
const LONG_TXT = `${LONG_NAME}notes.txt`

// The three normative widths. 360 and 393 are the phone widths the redesign is measured
// against (393 = the Pixel 5 the mobile project emulates); 1280 is the desktop baseline.
const WIDTHS = [360, 393, 1280] as const

// The band in which the optional Uploader column is offered at all (it is display:none
// below 1024px, and so is its chooser entry). Both ends are measured: the page content is
// capped at 960px, so 1440px has exactly as much room for the row as 1024px does — a gate
// that only checked the wide end would prove nothing about the narrow one.
const UPLOADER_WIDTHS = [1024, 1440] as const

// The 8rem name floor, in CSS pixels.
const NAME_FLOOR = 128

interface Box {
  x: number
  y: number
  width: number
  height: number
}

interface RowGeometry {
  viewportWidth: number
  docScrollWidth: number
  docClientWidth: number
  // PrimeVue puts `overflow: auto` on the table container unconditionally, so a table that
  // is too wide scrolls INSIDE that box instead of widening the page — which would make a
  // page-level overflow check pass while the controls sat off-screen. Measured explicitly.
  containerScrollWidth: number
  containerClientWidth: number
  rowBox: Box
  nameCellBox: Box
  nameTextBox: Box
  nameEllipsized: boolean
  nameStyle: { textOverflow: string; whiteSpace: string; overflowX: string }
  controls: { label: string | null; tag: string; box: Box }[]
}

async function seedDoc(
  request: APIRequestContext,
  title: string,
  files: Array<{ name: string; mimeType: string; path: string }>,
): Promise<string> {
  const docRes = await request.put('/api/document', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: new URLSearchParams([['title', title], ['language', 'eng']]).toString(),
  })
  const id = (await docRes.json()).id as string
  for (const f of files) {
    await request.put('/api/file', {
      multipart: { id, file: { name: f.name, mimeType: f.mimeType, buffer: readFileSync(f.path) } },
    })
  }
  return id
}

// Wait until the app answers a RUN of cheap calls cleanly. Seeding (and later purging) a
// hundred files leaves a backlog of async processing that starves the JDBC pool, and a
// saturated app answers /api/user with a 500 — which bounces the SPA to the login screen
// and, left unattended at teardown, fails whatever spec runs next. A single 200 proves
// nothing: it can slip through between two saturated moments.
async function waitForAppSettled(request: APIRequestContext): Promise<void> {
  await expect
    .poll(
      async () => {
        let clean = 0
        for (let i = 0; i < 5; i++) {
          if (!(await request.get('/api/user')).ok()) return 0
          clean++
          await new Promise((resolve) => setTimeout(resolve, 300))
        }
        return clean
      },
      { timeout: 120_000, intervals: [1_000, 2_000, 5_000] },
    )
    .toBe(5)
}

// ONE atomic layout read of a row: the row box, the name cell, whether the name's glyphs
// are actually clipped, and every action control's painted box — all at a single scroll
// position, so nothing shifts between measurements.
async function measureRow(page: Page, row: Locator): Promise<RowGeometry> {
  return row.evaluate((tr) => {
    const box = (el: Element): Box => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }
    const nameCell = tr.querySelector('td.file-col-name') as HTMLElement
    const nameText = nameCell.querySelector('.file-name-text') as HTMLElement
    const actionCell = tr.querySelector('td.file-col-actions') as HTMLElement
    const container = tr.closest('.p-datatable-table-container') as HTMLElement
    const controls = Array.from(actionCell.querySelectorAll('button, a')).map((el) => ({
      label: el.getAttribute('aria-label'),
      tag: el.tagName,
      box: box(el),
    }))
    return {
      viewportWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      docClientWidth: document.documentElement.clientWidth,
      containerScrollWidth: container.scrollWidth,
      containerClientWidth: container.clientWidth,
      rowBox: box(tr),
      nameCellBox: box(nameCell),
      nameTextBox: box(nameText),
      nameEllipsized: nameText.scrollWidth > nameText.clientWidth,
      nameStyle: {
        textOverflow: getComputedStyle(nameText).textOverflow,
        whiteSpace: getComputedStyle(nameText).whiteSpace,
        overflowX: getComputedStyle(nameText).overflowX,
      },
      controls,
    }
  })
}

// How many LINES the action cluster occupies, by distinct painted top edge. A cluster that wraps stays
// inside its row, so no containment check below would notice it.
function clusterLines(controls: { box: Box }[]): number {
  return new Set(controls.map((c) => Math.round(c.box.y))).size
}

const controlsOf = (name: string) => [`Open ${name}`, 'Download', `More actions for ${name}`]

// The opened menu and every entry of it, the last one included, are inside the viewport without scrolling.
async function assertMenuInViewport(menu: Locator, label: string) {
  // The menu grows while it opens; its box is final when nothing animates any more.
  await expect
    .poll(() => menu.evaluate((el) => el.getAnimations({ subtree: true }).length), { message: `${label}: open` })
    .toBe(0)
  const geom = await menu.evaluate((el) => {
    const edges = (target: Element) => {
      const r = target.getBoundingClientRect()
      return { name: target.getAttribute('aria-label'), top: r.top, left: r.left, right: r.right, bottom: r.bottom }
    }
    return {
      width: document.documentElement.clientWidth,
      height: window.innerHeight,
      boxes: [edges(el), ...Array.from(el.querySelectorAll('[role="menuitem"]'), edges)],
    }
  })
  expect(geom.boxes.length, `${label}: the menu has entries`).toBeGreaterThan(1)
  for (const box of geom.boxes) {
    const where = `${label}: ${box.name ?? 'the menu'}`
    expect(box.right - box.left, `${where} has a painted box`).toBeGreaterThan(0)
    expect(box.top, `${where} top inside the viewport`).toBeGreaterThanOrEqual(0)
    expect(box.left, `${where} left inside the viewport`).toBeGreaterThanOrEqual(0)
    expect(box.right, `${where} right inside the viewport`).toBeLessThanOrEqual(geom.width)
    expect(box.bottom, `${where} bottom inside the viewport`).toBeLessThanOrEqual(geom.height)
  }
}

// Open the menu of a file, check where it is painted, and use its last entry. Declined, so that the file
// is still there for the next width.
async function removeThroughMenuAndDecline(page: Page, file: Locator, label: string) {
  const menu = await openFileMenu(file)
  await assertMenuInViewport(menu, label)
  const last = menu.getByRole('menuitem').last()
  await expect(last).toHaveAccessibleName('Remove file')
  // An overlapping neighbour would intercept the pointer here.
  await last.click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: 'No' }).click()
  await expect(confirm).toBeHidden()
  await expect(file).toHaveCount(1)
}

function assertRowGeometry(
  geom: RowGeometry,
  expectedControls: string[],
  label: string,
) {
  // (a) nothing scrolls sideways — neither the page nor the table's own container (#170).
  expect(geom.docScrollWidth, `${label}: no horizontal page overflow`).toBeLessThanOrEqual(
    geom.docClientWidth + 1,
  )
  expect(
    geom.containerScrollWidth,
    `${label}: the table does not overflow its container sideways`,
  ).toBeLessThanOrEqual(geom.containerClientWidth + 1)
  // (b) these controls, in this order, and all of them on one line.
  expect(geom.controls.map((c) => c.label), `${label}: the controls, in order`).toEqual(expectedControls)
  expect(clusterLines(geom.controls), `${label}: the controls share one line`).toBe(1)
  // (c) the name column holds its 8rem floor and the name is genuinely truncated.
  expect(geom.nameCellBox.width, `${label}: name column at or above its 8rem floor`).toBeGreaterThanOrEqual(
    NAME_FLOOR,
  )
  // The truncation contract is on the name span itself, and it holds at every width…
  expect(geom.nameStyle, `${label}: the name is set to truncate, not to wrap or overflow`).toEqual({
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    overflowX: 'hidden',
  })
  // …the painted name never escapes its own cell (that escape IS #170)…
  expect(
    geom.nameTextBox.x + geom.nameTextBox.width,
    `${label}: the painted name stays inside its column`,
  ).toBeLessThanOrEqual(geom.nameCellBox.x + geom.nameCellBox.width + 1)
  // …and it really is truncated.
  expect(
    geom.nameEllipsized,
    `${label}: long name ellipsized rather than pushing the row wide`,
  ).toBe(true)
  // (d) every control is painted, inside the viewport, and inside its own row (not clipped).
  for (const c of geom.controls) {
    const where = `${label}: control ${c.label ?? '(unlabelled)'}`
    expect(c.box.width, `${where} keeps its natural width`).toBeGreaterThanOrEqual(34)
    expect(c.box.height, `${where} has a painted box`).toBeGreaterThan(0)
    expect(c.box.x, `${where} not off-screen left`).toBeGreaterThanOrEqual(-1)
    expect(c.box.x + c.box.width, `${where} right edge within the viewport`).toBeLessThanOrEqual(
      geom.viewportWidth + 1,
    )
    expect(c.box.y, `${where} top within its row`).toBeGreaterThanOrEqual(geom.rowBox.y - 1)
    expect(
      c.box.y + c.box.height,
      `${where} bottom within its row`,
    ).toBeLessThanOrEqual(geom.rowBox.y + geom.rowBox.height + 1)
  }
}

test.describe('file list row geometry (#170)', () => {
  test('the controls of a writable row and its menu stay visible, unclipped and clickable at 360px, 393px and desktop', async ({
    page,
    cleanup,
  }) => {
    const id = await seedDoc(page.request, unique('geom'), [
      { name: LONG_PDF, mimeType: 'application/pdf', path: pdf },
      { name: LONG_TXT, mimeType: 'text/plain', path: txt },
    ])
    cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))
    await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
    await openFileList(page)

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 })

      const pdfRow = page.locator('.file-data-table tbody tr', { hasText: LONG_PDF })
      await expect(pdfRow).toHaveCount(1)
      assertRowGeometry(await measureRow(page, pdfRow), controlsOf(LONG_PDF), `writable PDF @${width}`)

      const txtRow = page.locator('.file-data-table tbody tr', { hasText: LONG_TXT })
      await expect(txtRow).toHaveCount(1)
      assertRowGeometry(await measureRow(page, txtRow), controlsOf(LONG_TXT), `writable non-PDF @${width}`)

      // The PDF has the longest menu.
      await removeThroughMenuAndDecline(page, pdfRow, `writable PDF @${width}`)
    }
  })

  test('a read-only row keeps its Download anchor reachable and working at 360px, 393px and desktop', async ({
    page,
    browser,
    cleanup,
  }) => {
    const username = unique('geomro').replace(/[^a-z0-9]/gi, '').toLowerCase()
    await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
    await page.getByRole('button', { name: 'Add user' }).click()
    const dialog = page.getByRole('dialog', { name: 'Add user' })
    await dialog.locator('#add-user-name').fill(username)
    await dialog.locator('#add-user-email').fill(`${username}@example.com`)
    await dialog.locator('#add-user-pass').fill('Password1e2e')
    await dialog.getByRole('button', { name: 'Create' }).click()
    await expect(page.getByText('User created')).toBeVisible()
    cleanup.defer('delete the read-only viewer account', () => deleteUserApi(page.request, username))

    const id = await seedDoc(page.request, unique('geom-ro'), [
      { name: LONG_PDF, mimeType: 'application/pdf', path: pdf },
    ])
    cleanup.defer('purge the shared document', () => deleteDocApi(page.request, id))
    await gotoRouteReady(page, `/#/document/view/${id}/permissions`, ROUTE_ROOT.documentPermissions)
    const addForm = page.locator('.add-acl-form', { hasText: 'Add permission' })
    await addForm.locator('input').first().fill(username)
    await page.getByRole('option', { name: new RegExp(username) }).click()
    await addForm.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(page.getByText('Permission added')).toBeVisible()

    const ctx = await browser.newContext({
      storageState: { cookies: [], origins: [] },
      acceptDownloads: true,
    })
    cleanup.defer('close the read-only viewer context', () => ctx.close())
    const viewer = await ctx.newPage()
    await login(viewer, username, 'Password1e2e')
    await gotoRouteReady(viewer, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
    await openFileList(viewer)

    for (const width of WIDTHS) {
      await viewer.setViewportSize({ width, height: 800 })
      const row = viewer.locator('.file-data-table tbody tr', { hasText: LONG_PDF })
      await expect(row).toHaveCount(1)
      assertRowGeometry(await measureRow(viewer, row), controlsOf(LONG_PDF), `read-only @${width}`)

      const download = row.getByRole('link', { name: 'Download' })
      const [event] = await Promise.all([viewer.waitForEvent('download'), download.click()])
      expect(event.suggestedFilename(), `read-only @${width}: downloads its own file`).toBe(LONG_PDF)
    }
  })

  // #192/F3 — the OPTIONAL Uploader column, the widest of the three, takes its room from a row that the
  // 960px content cap keeps from growing at ANY window width. So this test enables the column for real
  // (through the chooser a user would use) and measures the row at both ends of the band.
  test('the Uploader column and the controls coexist across the 1024-1440 band', async ({
    page,
    cleanup,
  }) => {
    const id = await seedDoc(page.request, unique('geom-up'), [
      { name: LONG_PDF, mimeType: 'application/pdf', path: pdf },
    ])
    cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))

    await page.setViewportSize({ width: UPLOADER_WIDTHS[0], height: 800 })
    await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
    await openFileList(page)

    // Enable it the way a user does. The chooser itself is only offered above 640px, and
    // the Uploader entry only above 1023px — both true at this viewport.
    await page.locator('.file-columns-btn').click()
    await page.locator('label[for="file-col-uploader"]').click()
    await expect(page.locator('th.file-col-uploader')).toBeVisible()
    await page.keyboard.press('Escape')

    for (const width of UPLOADER_WIDTHS) {
      await page.setViewportSize({ width, height: 800 })
      const row = page.locator('.file-data-table tbody tr', { hasText: LONG_PDF })
      await expect(row).toHaveCount(1)
      // The column really is in play at this width — otherwise the measurement below would
      // be the ordinary desktop row wearing a different label.
      await expect(page.locator('td.file-col-uploader').first()).toBeVisible()
      assertRowGeometry(await measureRow(page, row), controlsOf(LONG_PDF), `uploader @${width}`)
      await removeThroughMenuAndDecline(page, row, `uploader @${width}`)
    }

    // THE BOUNDARY CASE. The Uploader PREFERENCE is stored per user and outlives the width
    // it was set at, but the column is force-hidden below 1024px. So at 1023px the preference must not
    // cost the row anything.
    await page.setViewportSize({ width: 1023, height: 800 })
    const hiddenRow = page.locator('.file-data-table tbody tr', { hasText: LONG_PDF })
    await expect(hiddenRow).toHaveCount(1)
    // The preference is still on — the class is still applied — but nothing renders.
    await expect(page.locator('.file-data-table.has-uploader')).toHaveCount(1)
    await expect(page.locator('th.file-col-uploader')).toBeHidden()
    const label = 'uploader preference @1023 (column hidden)'
    assertRowGeometry(await measureRow(page, hiddenRow), controlsOf(LONG_PDF), label)
  })
})

// #192/F2 — the GRID card's own action row. A tile is ~336px wide at 360px and no wider on a large screen
// (the grid is `auto-fill, minmax(280px, 1fr)` inside a 960px-capped page). The row is a flex row, so
// controls that do not fit neither widen the card nor spill out of it: they SHRINK. So the assertion that
// holds the row is the painted WIDTH of each control, alongside containment in the card and a real click on
// the last entry of the menu.
test.describe('file grid card geometry (#192)', () => {
  test('the controls of a card and its menu stay visible and clickable at 360px and 393px', async ({
    page,
    cleanup,
  }) => {
    const id = await seedDoc(page.request, unique('geomgrid'), [
      { name: LONG_PDF, mimeType: 'application/pdf', path: pdf },
    ])
    cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))
    // Grid is the default view, but the mode is remembered per user in localStorage and an
    // earlier spec may have left "list" there — pin it so this test measures the grid.
    await page.addInitScript(() => localStorage.setItem('teedy_file_view_mode:admin', 'grid'))
    await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
    await expect(page.locator('.file-preview-grid')).toBeVisible()

    for (const width of [360, 393] as const) {
      await page.setViewportSize({ width, height: 800 })
      // Every card, not the first one: there is one file, and a declined removal must leave it at that.
      const card = page.locator('.file-preview-card')
      await expect(card).toHaveCount(1)
      await expect(card).toBeVisible()

      const geom = await card.evaluate((el) => {
        const box = (target: Element) => {
          const r = target.getBoundingClientRect()
          return { x: r.x, y: r.y, width: r.width, height: r.height }
        }
        const actions = el.querySelector('.file-card-actions') as HTMLElement
        return {
          viewportWidth: window.innerWidth,
          docScrollWidth: document.documentElement.scrollWidth,
          docClientWidth: document.documentElement.clientWidth,
          cardBox: box(el),
          cardOverflow: getComputedStyle(el).overflow,
          actionsBox: box(actions),
          controls: Array.from(actions.querySelectorAll('button, a')).map((c) => ({
            label: c.getAttribute('aria-label'),
            tag: c.tagName,
            box: box(c),
          })),
        }
      })

      const where = `grid card @${width}`
      expect(geom.docScrollWidth, `${where}: no horizontal page overflow`).toBeLessThanOrEqual(
        geom.docClientWidth + 1,
      )
      expect(geom.controls.map((c) => c.label), `${where}: the controls, in order`).toEqual(controlsOf(LONG_PDF))
      expect(clusterLines(geom.controls), `${where}: the controls share one line`).toBe(1)
      // The card clips its overflow, so nothing that escapes it would be reachable — which
      // is why containment is asserted even though the measured failure mode is a squeeze.
      expect(geom.cardOverflow, `${where}: the card still clips its overflow`).toBe('hidden')
      // Geometry before declarations: a failure here has to be the one reported.
      for (const c of geom.controls) {
        const label = `${where}: control ${c.label ?? '(unlabelled)'}`
        expect(c.box.width, `${label} has a painted box`).toBeGreaterThan(0)
        expect(c.box.height, `${label} has a painted box`).toBeGreaterThan(0)
        // …AT ITS NATURAL SIZE: 34 is the measured 36 minus sub-pixel slack.
        expect(
          c.box.width,
          `${label} keeps its natural width (not squeezed)`,
        ).toBeGreaterThanOrEqual(34)
        expect(c.box.x, `${label} not off the card's left edge`).toBeGreaterThanOrEqual(
          geom.cardBox.x - 1,
        )
        expect(
          c.box.x + c.box.width,
          `${label} right edge inside the card`,
        ).toBeLessThanOrEqual(geom.cardBox.x + geom.cardBox.width + 1)
        expect(
          c.box.x + c.box.width,
          `${label} right edge within the viewport`,
        ).toBeLessThanOrEqual(geom.viewportWidth + 1)
        expect(c.box.y, `${label} top inside the action row`).toBeGreaterThanOrEqual(
          geom.actionsBox.y - 1,
        )
        expect(
          c.box.y + c.box.height,
          `${label} bottom inside the action row`,
        ).toBeLessThanOrEqual(geom.actionsBox.y + geom.actionsBox.height + 1)
      }

      await removeThroughMenuAndDecline(page, card, where)
    }
  })
})

// #196 — the page-flow half. The list used to switch to a 480px-tall inner scroller with a
// virtual window above 100 files, so a long file list scrolled inside a box while the page
// around it stood still (and only a slice of the rows existed in the DOM). It now flows
// with the page exactly like the grid. Runs under both Playwright projects, so the
// assertion is made at the desktop AND the mobile viewport.
test('a >100-file document renders every row and never grows an inner scroll container', async ({
  page,
  cleanup,
}) => {
  test.setTimeout(240_000)
  const COUNT = 101
  const id = await seedDoc(page.request, unique('flow'), [])
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))
  // Deleting a hundred files is itself a burst of work. Hand the app back healthy —
  // otherwise this spec's load, not their own code, is what the next specs measure. The
  // step's own timeout MUST exceed waitForAppSettled's internal budget (120s of polling):
  // the fixture's 10s default would abort the settle long before it can succeed and leave
  // exactly the contamination this step exists to prevent.
  cleanup.defer('let the app drain before the next spec', () => waitForAppSettled(page.request), {
    timeout: 130_000,
  })

  // STRICTLY sequential, and backing off on failure. Each upload fans out to the async
  // processing listeners (extraction + indexing), and a hundred of those in flight
  // saturate the app's JDBC pool — a parallel seeding loop exhausted it and took the rest
  // of the run down with it (observed 2026-07-25). So: one file at a time, retry on a
  // saturated server rather than hammering it, and let the queue drain before driving the
  // UI.
  const buffer = readFileSync(txt)
  for (let i = 0; i < COUNT; i++) {
    const name = `flow-${String(i).padStart(3, '0')}.txt`
    let uploaded = false
    for (let attempt = 0; attempt < 10 && !uploaded; attempt++) {
      const res = await page.request.put('/api/file', {
        multipart: { id, file: { name, mimeType: 'text/plain', buffer } },
      })
      uploaded = res.ok()
      if (!uploaded) await new Promise((resolve) => setTimeout(resolve, 1_000))
    }
    expect(uploaded, `seeded ${name}`).toBe(true)
    // Pace the loop to the server's own processing rate (~100-300ms per file): an
    // unpaced loop uploads far faster than the listeners drain and the backlog starves
    // the connection pool, which then fails unrelated requests — including the SPA's own
    // boot call, which lands the browser back on the login screen.
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
  // The seeding queue has to be drained before the UI is driven: a still-saturated app
  // answers /api/user with a 500, the SPA bounces to the login screen, and every later
  // assertion would be about that instead of about the layout. Waiting for the document's
  // own file list to come back complete is both the settle signal and a check that all 101
  // files really landed.
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`/api/file/list?id=${id}`)
        if (!res.ok()) return -1
        return ((await res.json()).files as unknown[]).length
      },
      { timeout: 120_000, intervals: [1_000, 2_000, 5_000] },
    )
    .toBe(COUNT)

  await waitForAppSettled(page.request)

  // Boot straight into list mode. The grid branch would mount 101 preview cards and pull a
  // thumbnail for each, which re-saturates the very pool the settle above waited for — and
  // this test is about the list, not the toggle.
  await page.addInitScript(() => {
    for (const key of ['teedy_file_view_mode:admin']) localStorage.setItem(key, 'list')
  })
  await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await expect(page.locator('.file-data-table')).toBeVisible()
  await expect(page.locator('.file-data-table tbody tr').first()).toBeVisible()

  const geom = await page.locator('.file-data-table').evaluate((root) => {
    const container = root.querySelector('.p-datatable-table-container') as HTMLElement
    return {
      rows: root.querySelectorAll('tbody tr').length,
      virtualScrollers: root.querySelectorAll('.p-datatable-virtualscroller, .p-virtualscroller').length,
      scrollable: root.classList.contains('p-datatable-scrollable'),
      containerScrollHeight: container.scrollHeight,
      containerClientHeight: container.clientHeight,
      // PrimeVue only sets a max-height on this box in scrollable mode; that inline cap is
      // exactly what turned the list into a 480px window.
      containerMaxHeight: container.style.maxHeight,
      rootScrollHeight: (root as HTMLElement).scrollHeight,
      rootClientHeight: (root as HTMLElement).clientHeight,
    }
  })

  // Every row exists — a windowed list renders only the slice in view.
  expect(geom.rows, 'every file row is rendered').toBe(COUNT)
  expect(geom.virtualScrollers, 'no virtual scroller is mounted').toBe(0)
  expect(geom.scrollable, 'the table is not in PrimeVue scrollable mode').toBe(false)
  // The table's own boxes never scroll internally: the page is the scroller.
  expect(
    geom.containerScrollHeight,
    'table container does not scroll internally',
  ).toBeLessThanOrEqual(geom.containerClientHeight + 1)
  expect(geom.rootScrollHeight, 'table root does not scroll internally').toBeLessThanOrEqual(
    geom.rootClientHeight + 1,
  )
  expect(geom.containerMaxHeight, 'table container carries no height cap').toBe('')
  // …and the list really is longer than the viewport, so "no inner scroll" is not true for
  // the trivial reason that everything fits. The nearest scrolling ancestor must be the
  // app's own page scroller (SHELL_PARTS.scroller), never the table: that is what "the list flows
  // with the page" means.
  const scroller = await page.locator('.file-data-table').evaluate((root, pageScroller) => {
    let el: HTMLElement | null = root as HTMLElement
    while (el) {
      if (el.scrollHeight > el.clientHeight + 1) {
        return { isTable: el === (root as HTMLElement), isPage: el.matches(pageScroller) }
      }
      el = el.parentElement
    }
    return null
  }, SHELL_PARTS.scroller)
  expect(scroller, 'the seeded list is long enough that something has to scroll').not.toBeNull()
  expect(scroller!.isTable, 'the scroller is not the table itself').toBe(false)
  expect(scroller!.isPage, 'the scroller is the app page scroller').toBe(true)
})
