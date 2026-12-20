import { AxeBuilder } from '@axe-core/playwright'
import { test, expect, type Page } from './fixtures'
import {
  addDocumentLink,
  deleteTagApi,
  expectResponseOk,
  expectShell,
  gotoDocumentList,
  gotoRouteReady,
  isMobileViewport,
  openAccountMenu,
  openNav,
  ROUTE_ROOT,
  SHELL_PARTS,
  unique,
  uniqueTag,
} from './helpers'
import { SHELL } from './shell'

// An automated accessibility scan of the new shell at its three widths, light and dark, with no rule
// switched off. It covers what belongs to the shell; what it finds in the screens inside is attached to the
// result and fails nothing here.
test.skip(SHELL !== 'new', 'this is about the new shell')
test.skip(({ isMobile }) => !!isMobile, 'the test sets its own widths')

const SHELL_ELEMENTS = [
  '.skip-link',
  '.top-bar',
  SHELL_PARTS.sidePanel,
  '.shell-rail',
  '.shell-bottom-bar',
  '.mobile-panel-drawer',
  '.p-menu',
]

/** Colours and positions are measured, so nothing may be half way to its place. */
async function settle(page: Page): Promise<void> {
  await page.mouse.move(0, 0)
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
}

async function severe(scan: AxeBuilder): Promise<string[]> {
  const { passes, violations } = await scan.analyze()
  expect(passes.length, 'the scan has looked at something').toBeGreaterThan(0)
  return violations
    .filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .flatMap(({ id, impact, nodes }) => nodes.map(({ target, failureSummary }) => `${impact} ${id}: ${target.join(' ')}\n${failureSummary}`))
}

async function expectAccessible(page: Page, state: string, expected: string[]): Promise<void> {
  await settle(page)
  const scan = new AxeBuilder({ page })
  for (const element of SHELL_ELEMENTS) {
    if (await page.locator(element).count()) scan.include(element)
    else expect(expected, `${state}: ${element} has to be there`).not.toContain(element)
  }
  expect.soft(await severe(scan), state).toEqual([])
}

const WIDTHS = [
  [1280, SHELL_PARTS.sidePanel],
  [800, '.shell-rail'],
  [393, '.shell-bottom-bar'],
] as const

for (const [width, chrome] of WIDTHS) {
  for (const theme of ['light', 'dark'] as const) {
    test(`the shell has no serious finding at ${width}px in ${theme} mode`, async ({ page, cleanup }, testInfo) => {
      test.slow()
      const parent = uniqueTag('axe')
      const parentRes = await page.request.put('/api/tag', { form: { name: parent, color: '#3399cc' } })
      await expectResponseOk(parentRes, 'create a tag')
      const parentId = (await parentRes.json()).id as string
      // A branch, because only that has something to open.
      const childRes = await page.request.put('/api/tag', { form: { name: uniqueTag('axe'), color: '#cc9933', parent: parentId } })
      await expectResponseOk(childRes, 'create a tag below it')
      const childId = (await childRes.json()).id as string
      cleanup.defer('delete the child tag', () => deleteTagApi(page.request, childId))
      cleanup.defer('delete the tag', () => deleteTagApi(page.request, parentId))
      const filter = unique('axe-filter')
      const saved = await page.request.put('/api/savedfilter', { form: { name: filter, query: `search=${filter}` } })
      await expectResponseOk(saved, 'save a filter')
      const filterId = (await saved.json()).id as string
      cleanup.defer('delete the saved filter', async () => {
        await expectResponseOk(await page.request.delete(`/api/savedfilter/${filterId}`), 'delete the saved filter')
      })
      await page.addInitScript((dark) => localStorage.setItem('teedy-dark-mode', dark), String(theme === 'dark'))
      await page.route(/\/api\/app$/, async (route) => {
        const response = await route.fetch()
        const footer_links = [{ label: 'Imprint', url: 'https://example.com/imprint' }]
        await route.fulfill({ response, json: { ...(await response.json()), footer_links } })
      })

      await page.setViewportSize({ width, height: 800 })
      await gotoRouteReady(page, `/#/document?tags=${parentId}`, ROUTE_ROOT.documentList)
      await expectShell(page)
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark-mode/ : /new-shell/)
      await expectAccessible(page, 'the list with a filter', ['.top-bar', chrome])

      const drawer = isMobileViewport(page) ? ['.mobile-panel-drawer'] : []
      const nav = await openNav(page)
      await expect(nav.getByRole('link', { name: filter })).toBeVisible()
      await expect(nav.getByRole('button', { name: parent })).toBeVisible()
      await expect(nav.getByRole('link', { name: 'Imprint' })).toBeVisible()
      await expectAccessible(page, 'the whole navigation', [chrome, ...drawer])

      await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
      await expect((await openNav(page)).getByRole('link', { name: 'Monitoring' })).toBeVisible()
      await expectAccessible(page, 'the settings in the navigation', [chrome, ...drawer])

      await page.reload()
      await expectShell(page)
      await openAccountMenu(page)
      await expectAccessible(page, 'the account menu', ['.top-bar', chrome, '.p-menu'])

      await gotoDocumentList(page)
      await page.reload()
      await expectShell(page)
      await expect(addDocumentLink(page)).toBeVisible()
      await expect(page.locator(ROUTE_ROOT.documentList)).toBeVisible()
      await settle(page)
      const inside = new AxeBuilder({ page }).include('#main-content')
      await testInfo.attach('findings inside the screen', {
        body: (await severe(inside)).join('\n\n') || 'none',
        contentType: 'text/plain',
      })
    })
  }
}
