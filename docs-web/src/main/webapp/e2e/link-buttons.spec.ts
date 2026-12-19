import { test, expect, type Locator, type Page } from './fixtures'
import { measureContrast, MINIMUM_RATIO } from './component-gallery/contrast'
import {
  deleteDocApi,
  expectResponseOk,
  expectRouteReady,
  gotoDocumentList,
  gotoRaw,
  gotoRouteReady,
  openFileList,
  ROUTE_ROOT,
  unique,
} from './helpers'
import { enterNewShell } from './shell'

// A button that is a link used to take the colour of plain links instead of its own, which made the
// action of the default-password banner unreadable. Corrected in the new shell only, so every test here
// runs there.

/** The colour the element ends up with: buttons fade into their hovered look. */
const colourOf = (element: Locator) =>
  element.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((fade) => fade.finished.catch(() => undefined)))
    return getComputedStyle(el).color
  })

/** What a colour token is worth where the routed screens are, in the notation of a computed style. */
const tokenColour = (page: Page, token: string) =>
  page.locator('#main-content').evaluate((main, name) => {
    const probe = document.createElement('span')
    probe.style.color = `var(${name})`
    main.append(probe)
    const { color } = getComputedStyle(probe)
    probe.remove()
    return color
  }, token)

for (const theme of ['light', 'dark'] as const) {
  test.describe(`in ${theme} mode`, () => {
    test.beforeEach(async ({ page }) => {
      await enterNewShell(page.context())
      await page.addInitScript((dark) => localStorage.setItem('teedy-dark-mode', dark), String(theme === 'dark'))
    })

    test('the action of the default-password banner is readable, hovered and focused as well', async ({ page }) => {
      await gotoDocumentList(page)
      const action = page.locator('.default-password-banner').getByRole('link')
      const expectReadable = async (state: string) => {
        const measured = await measureContrast(action)
        expect(measured.map(({ text }) => text)).toEqual(['Change password'])
        expect.soft(measured[0].ratio, `${state}: ${measured[0].ratio}`).toBeGreaterThanOrEqual(MINIMUM_RATIO)
      }
      await page.mouse.move(0, 0)
      await expectReadable('at rest')
      await action.hover()
      await expectReadable('hovered')
      await expect(action).toHaveCSS('text-decoration-line', 'none')
      await page.mouse.move(0, 0)
      await action.focus()
      await expectReadable('focused')
      await action.press('Enter')
      await expectRouteReady(page, '/#/settings/account', ROUTE_ROOT.settingsAccount)
    })

    test('the download buttons of a document look like the buttons next to them', async ({ page, cleanup }) => {
      const created = await page.request.put('/api/document', { form: { title: unique('link-button'), language: 'eng' } })
      await expectResponseOk(created, 'create the document')
      const { id } = await created.json()
      cleanup.defer('purge the document', () => deleteDocApi(page.request, id))
      const uploaded = await page.request.put('/api/file', {
        multipart: { id, file: { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') } },
      })
      await expectResponseOk(uploaded, 'upload the file')

      await gotoRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
      const header = page.locator('.doc-header-actions')
      const download = header.getByRole('link', { name: 'Download' })
      const edit = header.getByRole('button', { name: 'Edit' })
      expect(await colourOf(download)).toBe(await colourOf(edit))
      await page.mouse.move(0, 0)
      await download.hover()
      expect(await colourOf(download)).toBe(await colourOf(edit))
      await expect(download).toHaveCSS('text-decoration-line', 'none')

      await openFileList(page)
      const row = page.locator('.file-data-table')
      expect(await colourOf(row.locator('.file-action-download'))).toBe(
        await colourOf(row.locator('.file-action-menu').getByRole('button', { name: 'Open note.txt', exact: true })),
      )
    })

    test('the way back from an unknown address has the colour of an outlined button', async ({ page }) => {
      // raw: an unknown address has no route root of its own.
      await gotoRaw(page, '/#/no-such-page')
      const back = page.locator('.not-found-link')
      await expect(back).toBeVisible()
      const own = await tokenColour(page, '--p-button-outlined-primary-color')
      await page.mouse.move(0, 0)
      expect(await colourOf(back)).toBe(own)
      await back.hover()
      expect(await colourOf(back), 'hovered').toBe(own)
    })

    test('a plain link keeps its colours', async ({ page }) => {
      await gotoDocumentList(page)
      await page.locator('#main-content').evaluate((main) => {
        const link = document.createElement('a')
        link.href = '#/document'
        link.textContent = 'plain link'
        main.prepend(link)
      })
      const link = page.getByRole('link', { name: 'plain link' })
      await page.mouse.move(0, 0)
      expect(await colourOf(link)).toBe(await tokenColour(page, '--p-primary-color'))
      await link.hover()
      expect(await colourOf(link)).toBe(await tokenColour(page, '--p-primary-600'))
      await expect(link).toHaveCSS('text-decoration-line', 'underline')
    })
  })
}
