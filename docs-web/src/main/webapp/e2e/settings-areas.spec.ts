import { test, expect, type Page } from './fixtures'
import { closeNav, expectRouteReady, expectShell, gotoRouteReady, isMobileViewport, menuButton, navDrawer, openNav, ROUTE_ROOT } from './helpers'
import { enterNewShell } from './shell'

// How the new shell names and groups the settings, in the hub and in the navigation. It is asked for here,
// whichever shell the run is for.
test.beforeEach(({ page }) => enterNewShell(page.context()))

// Written out and not read from the app, so that an entry cannot move or change its name unnoticed.
const AREAS = [
  ['Personal', ['User account', 'API Keys']],
  ['Access & Users', ['Users', 'Groups', 'LDAP authentication', 'OIDC authentication']],
  ['Content Model', ['Document types', 'Custom metadata', 'Vocabularies', 'Auto-tagging rules', 'Workflows']],
  ['Integrations', ['Mail import', 'Webhooks']],
  ['System', ['Configuration', 'Branding', 'Statistics', 'Monitoring', 'About']],
] as const

const aboutDialog = (page: Page) => page.getByRole('dialog', { name: 'About', exact: true })

async function openHub(page: Page): Promise<void> {
  await gotoRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  await expectShell(page)
}

test('the hub and the navigation have the same areas with the same entries', async ({ page }) => {
  await openHub(page)
  const hub = page.locator(ROUTE_ROOT.settingsHub)
  await expect(hub.getByRole('heading', { level: 2 })).toHaveText(AREAS.map(([area]) => area))
  for (const [area, entries] of AREAS) {
    await expect(hub.getByRole('navigation', { name: area, exact: true }).locator('.hub-entry-title')).toHaveText([...entries])
  }

  const nav = await openNav(page)
  await expect(nav.locator('.panel-settings .panel-heading')).toHaveText(AREAS.map(([area]) => area))
  for (const [area, entries] of AREAS) {
    await expect(nav.getByRole('list', { name: area, exact: true }).getByRole('listitem')).toHaveText([...entries])
  }
  await closeNav(page)
})

test('the mail import keeps its address and has its new name there too', async ({ page }) => {
  await openHub(page)
  await page.locator('.hub-entry').filter({ hasText: 'Mail import' }).click()
  await expectRouteReady(page, '/#/settings/inbox', ROUTE_ROOT.settingsInbox)
  await expect(page.getByRole('heading', { level: 1, name: 'Mail import', exact: true })).toBeVisible()
  await expect(page.getByText('Inbox scanning')).toHaveCount(0)
})

test('About opens over the screen and gives the focus back', async ({ page }) => {
  await openHub(page)
  const inHub = page.locator(ROUTE_ROOT.settingsHub).getByRole('button', { name: /^About/ })
  await inHub.focus()
  await page.keyboard.press('Enter')
  await expect(aboutDialog(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(aboutDialog(page)).toBeHidden()
  await expect(inHub).toBeFocused()

  const inNavigation = (await openNav(page)).getByRole('button', { name: 'About', exact: true })
  await inNavigation.focus()
  await page.keyboard.press('Enter')
  await expect(aboutDialog(page)).toBeVisible()
  await expect(navDrawer(page), 'the drawer makes way').toBeHidden()
  // A click that does not reach the button would mean that the drawer has left its cover behind.
  await aboutDialog(page).getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(aboutDialog(page)).toBeHidden()
  await expect(isMobileViewport(page) ? menuButton(page) : inNavigation).toBeFocused()
  await expectRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
})
