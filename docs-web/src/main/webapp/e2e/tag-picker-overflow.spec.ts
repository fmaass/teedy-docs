import { test, expect, type Page, type CleanupFixture } from './fixtures'
import {
  uniqueTag,
  isMobileViewport,
  deleteTagApi,
  expectResponseOk,
  gotoRaw,
  expectRouteReady,
  ROUTE_ROOT,
} from './helpers'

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
