import { test, expect, type Locator, type Page, type CleanupFixture } from './fixtures'
import {
  unique,
  uniqueTag,
  isMobileViewport,
  deleteTagApi,
  expectResponseOk,
  gotoRaw,
  expectRouteReady,
  ROUTE_ROOT,
} from './helpers'
import { SHELL } from './shell'

// TEEDY-184 — a synonym match labels its option "<tag> (via <synonym>)", which with two
// generated names is wider than the 393 px mobile viewport. The picker's overlay is portaled to
// <body> and sized by its content, so that one label used to widen the panel past the viewport
// (document scrollWidth 439 against a 393 px client width), and PrimeVue's absolutePosition then
// pulled the panel off its field to the viewport's left edge. The panel has to stay on its field
// and inside the viewport, and the long label has to wrap there rather than be clipped.

interface Geometry {
  scrollWidth: number
  clientWidth: number
  field: { left: number; width: number }
  overlay: { left: number; right: number; width: number }
  label: {
    scrollWidth: number
    clientWidth: number
    unwrappedWidth: number
    lines: number
    text: string
  }
}

/** What the open picker occupies, read in one pass so every number belongs to the same frame. */
async function readGeometry(page: Page, optionName: string): Promise<Geometry> {
  return page.evaluate((name) => {
    const field = document.getElementById('edit-tags')!.getBoundingClientRect()
    const overlayEl = document.querySelector('.p-multiselect-overlay') as HTMLElement
    const overlay = overlayEl.getBoundingClientRect()
    const option = Array.from(overlayEl.querySelectorAll('[role="option"]')).find(
      (el) => el.getAttribute('aria-label') === name || el.textContent?.trim() === name,
    ) as HTMLElement
    // PrimeVue renders the label as the option's only direct <span> (the checkbox is a <div>;
    // a ripple, when enabled, adds a .p-ink span).
    const labelEl = option.querySelector(':scope > span:not(.p-ink)') as HTMLElement
    // The label's width on one line, measured off-screen with the option's own font — the width
    // the panel would have to be to show it without wrapping.
    const probe = document.createElement('span')
    probe.textContent = labelEl.textContent
    probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;left:-10000px'
    probe.style.font = getComputedStyle(labelEl).font
    document.body.appendChild(probe)
    const unwrappedWidth = probe.getBoundingClientRect().width
    probe.remove()
    // Line boxes the label's text occupies: one rect per line fragment, deduplicated by top.
    const range = document.createRange()
    range.selectNodeContents(labelEl)
    const lines = new Set(Array.from(range.getClientRects(), (r) => Math.round(r.top))).size
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      field: { left: field.left, width: field.width },
      overlay: {
        left: overlay.left,
        right: overlay.right,
        width: overlay.width,
      },
      label: {
        scrollWidth: labelEl.scrollWidth,
        clientWidth: labelEl.clientWidth,
        unwrappedWidth,
        lines,
        text: labelEl.textContent ?? '',
      },
    }
  }, optionName)
}

/**
 * A tag with a synonym whose "(via …)" label outruns the mobile viewport, and the document
 * editor opened on a full reload so the SPA's cached tag list (staleTime 60s) includes it.
 */
async function seedAndOpenPicker(page: Page, cleanup: CleanupFixture) {
  // Both prefixes take the whole budget uniqueTag allows, so on the mobile projection the label
  // outruns the viewport — the precondition in the first test proves it rather than assuming it.
  const tagName = uniqueTag('wide-label-tag')
  const synonym = uniqueTag('wide-label-syn')

  const res = await page.request.put('/api/tag', {
    form: { name: tagName, color: '#3399cc', synonyms: synonym },
  })
  await expectResponseOk(res, `create tag ${tagName} with synonym ${synonym}`)
  const tagId = (await res.json()).id as string
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))

  await gotoRaw(page, '/#/document/add')
  await page.reload()
  await expectRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)

  const overlay = page.locator('.p-multiselect-overlay')
  await page.locator('#edit-tags').click()
  await expect(overlay).toBeVisible()
  return { tagName, synonym, overlay, filter: overlay.locator('input.tp-filter-input') }
}

/** The long-label invariants, polled because the overlay realigns after every change. */
async function expectLongLabelContained(page: Page, label: string, message: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const g = await readGeometry(page, label)
        return {
          documentOverflow: g.scrollWidth - g.clientWidth,
          overlayPastViewport: Math.max(0, Math.round(g.overlay.right - g.clientWidth)),
          overlayOffField: Math.round(Math.abs(g.overlay.left - g.field.left)),
          labelClipped: Math.max(0, g.label.scrollWidth - g.label.clientWidth),
          labelWraps: g.label.unwrappedWidth > g.overlay.width ? g.label.lines > 1 : true,
          labelText: g.label.text,
        }
      },
      { message },
    )
    .toEqual({
      documentOverflow: 0,
      overlayPastViewport: 0,
      overlayOffField: 0,
      labelClipped: 0,
      labelWraps: true,
      labelText: label,
    })
}

test('a synonym option longer than the viewport wraps inside a panel that stays on its field', async ({
  page,
  cleanup,
}) => {
  const { tagName, synonym, overlay, filter } = await seedAndOpenPicker(page, cleanup)

  // A short label keeps the look it always had: one line, the panel on its field, and on
  // desktop exactly the field's width.
  await filter.fill(tagName)
  await expect(overlay.getByRole('option', { name: tagName, exact: true })).toBeVisible()
  await expect
    .poll(
      async () => {
        const g = await readGeometry(page, tagName)
        return {
          lines: g.label.lines,
          overlayOffField: Math.round(Math.abs(g.overlay.left - g.field.left)),
          widthOverField: isMobileViewport(page) ? 0 : Math.round(g.overlay.width - g.field.width),
        }
      },
      { message: 'a short label leaves the panel as it was' },
    )
    .toEqual({ lines: 1, overlayOffField: 0, widthOverField: 0 })

  // The long label.
  const label = `${tagName} (via ${synonym})`
  await filter.fill(synonym)
  const option = overlay.getByRole('option', { name: label, exact: true })
  await expect(option).toBeVisible()

  if (isMobileViewport(page)) {
    const g = await readGeometry(page, label)
    expect(
      g.label.unwrappedWidth,
      'precondition: on one line the label is wider than the mobile viewport',
    ).toBeGreaterThan(g.clientWidth)
  }

  await expectLongLabelContained(
    page,
    label,
    'the long label wraps inside a panel that stays on its field and in the viewport',
  )

  await page.keyboard.press('Escape')
})

// A phone keeps the picker open through a rotation (PrimeVue closes it on resize only on
// non-touch devices), so the width cap has to follow the viewport while the overlay is up.
test('rotating to portrait with the long label open keeps the panel inside the viewport', async ({
  page,
  cleanup,
}) => {
  test.skip(!isMobileViewport(page), 'the overlay stays open through a resize only on touch devices')
  const portrait = page.viewportSize()!
  await page.setViewportSize({ width: portrait.height, height: portrait.width })

  const { tagName, synonym, overlay, filter } = await seedAndOpenPicker(page, cleanup)
  const label = `${tagName} (via ${synonym})`
  await filter.fill(synonym)
  await expect(overlay.getByRole('option', { name: label, exact: true })).toBeVisible()

  await page.setViewportSize(portrait)
  await expect(overlay, 'the overlay is still open after the rotation').toBeVisible()
  await expectLongLabelContained(page, label, 'after the rotation the panel fits the portrait viewport')

  await page.keyboard.press('Escape')
})

// The other way round the new shell brings a rail in, which pushes the field to the right and takes away
// some of the room that the width cap was measured with.
test('rotating to landscape with the long label open keeps the panel on its field', async ({ page, cleanup }) => {
  test.skip(!isMobileViewport(page), 'the overlay stays open through a resize only on touch devices')
  const portrait = page.viewportSize()!
  const { tagName, synonym, overlay, filter } = await seedAndOpenPicker(page, cleanup)
  const label = `${tagName} (via ${synonym})`
  await filter.fill(synonym)
  await expect(overlay.getByRole('option', { name: label, exact: true })).toBeVisible()
  await expectLongLabelContained(page, label, 'before the rotation the panel fits the portrait viewport')

  await page.setViewportSize({ width: portrait.height, height: portrait.width })
  if (SHELL === 'new') await expect(page.locator('.shell-rail'), 'the rail has come in').toBeVisible()
  await expect(overlay, 'the overlay is still open after the rotation').toBeVisible()
  await expectLongLabelContained(page, label, 'after the rotation the panel is on its field in landscape')
  await expect(filter).toBeFocused()
  await expect(filter).toHaveValue(synonym)

  await page.keyboard.press('Escape')
})

// The tag picker realigns itself; a plain list of PrimeVue does so at most when the window turns from upright
// to lying, and relies on the new shell for every other change.
const RAIL = '.shell-rail'
const BAR = '.shell-bottom-bar'
const PANEL = 'aside.left-panel'

// All of them high enough for the list above or below its field: in a low window PrimeVue lays it on top.
for (const [change, from, before, to, after] of [
  ['rail to bar', { width: 700, height: 1100 }, RAIL, { width: 600, height: 1100 }, BAR],
  ['bar to rail', { width: 600, height: 1100 }, BAR, { width: 700, height: 1100 }, RAIL],
  ['panel to bar', { width: 1100, height: 1200 }, PANEL, { width: 600, height: 1200 }, BAR],
  ['bar to panel', { width: 600, height: 1200 }, BAR, { width: 1100, height: 1200 }, PANEL],
  ['panel to rail by a rotation', { width: 1180, height: 820 }, PANEL, { width: 820, height: 1180 }, RAIL],
  ['rail to panel by a rotation', { width: 820, height: 1180 }, RAIL, { width: 1180, height: 820 }, PANEL],
] as const) {
  test(`an open list stays on its field: ${change}`, async ({ page, hasTouch }) => {
    test.skip(SHELL !== 'new', 'the old shell leaves a plain list where it was opened')
    test.skip(!hasTouch, 'the overlay stays open through a resize only on touch devices')
    await page.setViewportSize(from)
    await gotoRaw(page, '/#/document/add')
    await expectRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
    await expect(page.locator(before)).toBeVisible()

    const field = page.locator('#edit-lang')
    const overlay = page.locator('.p-select-overlay')
    const fieldBefore = (await field.boundingBox())!
    await field.click()
    await expect(overlay).toBeVisible()
    await expectOnField(field, overlay, 'the list opens on its field')

    await page.setViewportSize(to)
    await expect(page.locator(after), 'the navigation has changed').toBeVisible()
    await expect(page.locator(before)).toHaveCount(0)
    const fieldAfter = (await field.boundingBox())!
    expect([fieldAfter.x, fieldAfter.width], 'precondition: the field has moved').not.toEqual([fieldBefore.x, fieldBefore.width])
    await expect(overlay, 'the list is still open').toBeVisible()
    await expectOnField(field, overlay, 'the list is on its field in the new layout')

    await page.keyboard.press('Escape')
  })
}

// PrimeVue measures the list before it moves it. At its old place, beside a rail that is gone, the list would be
// only as wide as the field, and where the label needs one line more than at its new place, a list above its
// field would end up that much too high.
test('a list above its field stays next to it when a long label wraps differently', async ({ page, hasTouch, cleanup }) => {
  test.skip(SHELL !== 'new', 'only the new shell takes a rail away')
  test.skip(!hasTouch, 'the overlay stays open through a resize only on touch devices')
  test.slow()
  const { tagName, synonym, overlay, filter } = await seedAndOpenPicker(page, cleanup)
  const label = `${tagName} (via ${synonym})`
  const field = page.locator('#edit-tags')
  await page.keyboard.press('Escape')
  await expect(overlay).toBeHidden()

  // Where the label breaks depends on the font. The list can be wider than its field by the 36px beside it, so
  // in steps of 36px no width is left out, and the change from one line to two is at one of them.
  const wrapsDifferently: number[] = []
  for (const width of [639, 603, 567, 531, 495, 459, 423, 393]) {
    // Low enough that the list has no room below the field, and high enough that nothing scrolls.
    await page.setViewportSize({ width, height: 1600 })
    await expect(page.locator(BAR)).toBeVisible()
    const at = (await field.boundingBox())!
    const height = Math.ceil(at.y + at.height) + 70
    await page.setViewportSize({ width: 700, height })
    await expect(page.locator(RAIL)).toBeVisible()
    await field.click()
    await expect(overlay).toBeVisible()
    await filter.fill(synonym)
    await expect(overlay.getByRole('option', { name: label, exact: true })).toBeVisible()

    await page.setViewportSize({ width, height })
    await expect(page.locator(BAR)).toBeVisible()
    await expect(overlay, 'the list is still open').toBeVisible()
    await expectOnField(field, overlay, `the list is on its field at ${width}px`)
    const top = (await field.boundingBox())!.y
    const panel = (await overlay.boundingBox())!
    expect(panel.y + panel.height, 'precondition: the list is above its field').toBeLessThanOrEqual(top + 1)
    const tallerAtFieldWidth = await overlay.evaluate((el) => {
      const copy = el.cloneNode(true) as HTMLElement
      Object.assign(copy.style, { visibility: 'hidden', insetInlineStart: '0', top: '0' })
      copy.style.width = copy.style.maxWidth = `${document.getElementById('edit-tags')!.offsetWidth}px`
      document.body.append(copy)
      const taller = copy.offsetHeight > (el as HTMLElement).offsetHeight
      copy.remove()
      return taller
    })
    if (tallerAtFieldWidth) wrapsDifferently.push(width)
    await page.keyboard.press('Escape')
    await expect(overlay).toBeHidden()
  }
  expect(wrapsDifferently, 'precondition: at one width the label needs more lines at the width of the field').not.toEqual([])
})

// PrimeVue writes the width a calendar has into its style each time it places it. The field here has the
// width of the form, which is more than a phone has.
test('an open calendar of a wide date field takes the width of a narrow window', async ({ page, hasTouch, cleanup }) => {
  test.skip(SHELL !== 'new', 'the old shell leaves a calendar where it was opened')
  test.skip(!hasTouch, 'the overlay stays open through a resize only on touch devices')
  const name = unique('wide-date')
  const res = await page.request.put('/api/metadata', { form: { name, type: 'DATE' } })
  await expectResponseOk(res, 'create the date field')
  const id = (await res.json()).id as string
  cleanup.defer('delete the date field', async () => {
    await expectResponseOk(await page.request.delete(`/api/metadata/${id}`), 'delete the date field')
  })

  // High enough that the form does not scroll on the way, which would close the calendar.
  await page.setViewportSize({ width: 1000, height: 1600 })
  await gotoRaw(page, '/#/document/add')
  await page.reload()
  await expectRouteReady(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  const input = page.locator(`#meta-${id}`)
  const field = page.locator('.p-datepicker').filter({ has: input })
  const overlay = page.locator('.p-datepicker-panel')
  expect((await field.boundingBox())!.width, 'precondition: the field is wider than a phone').toBeGreaterThan(393)
  await input.click()
  await expect(overlay).toBeVisible()
  await expectOnField(field, overlay, 'the calendar opens on its field')

  await page.setViewportSize({ width: 393, height: 1600 })
  await expect(page.locator(BAR), 'the navigation has changed').toBeVisible()
  await expect(overlay, 'the calendar is still open').toBeVisible()
  await expectOnField(field, overlay, 'the calendar is on its field and in the window')

  await page.keyboard.press('Escape')
})

/** One edge in line with the field, as PrimeVue places it, and directly above or below. */
async function expectOnField(field: Locator, overlay: Locator, message: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const at = (await field.boundingBox())!
        return overlay.evaluate((el, f) => {
          const panel = el.getBoundingClientRect()
          const aside = Math.min(Math.abs(panel.left - f.x), Math.abs(panel.right - (f.x + f.width)))
          // Not clamped at zero, so that a panel lying on its field is found as well.
          const gap = Math.min(Math.abs(panel.top - (f.y + f.height)), Math.abs(f.y - panel.bottom))
          return {
            aside: Math.round(aside),
            // PrimeVue leaves a narrow gap between the two.
            adjoins: gap <= 5 || `${Math.round(gap)}px`,
            pastViewport: Math.max(0, Math.round(panel.right - document.documentElement.clientWidth)),
          }
        }, at)
      },
      { message },
    )
    .toEqual({ aside: 0, adjoins: true, pastViewport: 0 })
}
