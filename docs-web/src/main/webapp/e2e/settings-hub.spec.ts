import { test, expect } from './fixtures'
import {
  unique,
  login,
  deleteUserApi,
  openNav,
  closeNav,
  ROUTE_ROOT,
  gotoDocumentList,
  gotoRouteReady,
  SHELL_PARTS,
} from './helpers'
import { SHELL } from './shell'

// #64: /settings is a landing HUB (a grouped, annotated list), not the old redirect
// to the Account form. These specs assert, against the real app:
//   - navigating to /#/settings renders the hub (its H1 + section headings), NOT the
//     Account settings form;
//   - the hub shows the grouped sections;
//   - a hub entry is a real link that navigates to its leaf settings route.
// The default project is logged in as admin, so all three admin groups are visible.

test('the /settings landing renders the hub, not the account form', async ({ page }) => {
  await gotoRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  // Stays on /settings (no redirect to /settings/account).
  await expect(page).toHaveURL(/#\/settings$/)

  // The hub heading (H1 "Settings") is present…
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  // …and this is NOT the Account form (whose "User account" H1 / username field is absent).
  await expect(page.getByRole('heading', { name: 'User account' })).toHaveCount(0)

  // The grouped section headings render (Personal always; admin groups for admin).
  await expect(page.getByRole('heading', { level: 2, name: 'Personal' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Access & Users' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'Content Model' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 2, name: 'System' })).toBeVisible()

  // The load-bearing feature: an entry carries a one-line description.
  await expect(
    page.getByText('Your profile, password, language, two-factor authentication and active sessions.'),
  ).toBeVisible()
})

test('a hub entry navigates to its leaf settings route', async ({ page }) => {
  await gotoRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  // Click the Users entry (an admin group leaf) — a real router-link.
  await page.getByRole('link', { name: /Users/ }).first().click()
  await expect(page).toHaveURL(/#\/settings\/users$/)
  await expect(page.getByRole('button', { name: 'Add user' })).toBeVisible()
})

// A NON-admin reaches the hub (it is for everyone) but sees only the Personal
// section — the three admin groups are gated on isAdmin. Created via Settings › Users
// as admin, then driven from a fresh cookie-less context.
test('a non-admin sees the hub with only the Personal section', async ({ page, browser, cleanup }) => {
  const username = unique('hub').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const password = 'HubPass123'
  const email = `${username}@example.com`

  await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
  await page.getByRole('button', { name: 'Add user' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('#add-user-name').fill(username)
  await dialog.locator('#add-user-email').fill(email)
  await dialog.locator('#add-user-pass').fill(password)
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByText('User created')).toBeVisible()
  cleanup.defer('delete the non-admin user', () => deleteUserApi(page.request, username))

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  const userPage = await ctx.newPage()
  await login(userPage, username, password)

  await gotoRouteReady(userPage, '/#/settings', ROUTE_ROOT.settingsHub)
  await expect(userPage).toHaveURL(/#\/settings$/)
  // The hub renders for the non-admin: its H1 + the Personal section.
  await expect(userPage.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()
  await expect(userPage.getByRole('heading', { level: 2, name: 'Personal' })).toBeVisible()
  // But NONE of the admin group headings are present.
  await expect(userPage.getByRole('heading', { level: 2, name: 'Access & Users' })).toHaveCount(0)
  await expect(userPage.getByRole('heading', { level: 2, name: 'Content Model' })).toHaveCount(0)
  await expect(userPage.getByRole('heading', { level: 2, name: 'System' })).toHaveCount(0)

  await ctx.close()
})

// #62: the running app version renders as a muted label in the sidebar footer. The old shell shows it
// directly ABOVE the two footer nav buttons (Manage Tags / Settings) and only in the settings/tag (admin)
// context; the new shell has it at the foot of the panel on every screen. Works on both the desktop aside
// and the mobile nav Drawer.
test('the app version sits in the sidebar footer (#62)', async ({ page }) => {
  await gotoRouteReady(page, '/#/settings', ROUTE_ROOT.settingsHub)
  const nav = await openNav(page)

  const version = nav.locator(SHELL_PARTS.appVersion)
  await expect(version).toBeVisible()
  await expect(version).toHaveText(/^v\d+\.\d+\.\d+/)

  if (SHELL === 'old') {
    // It renders above the first footer nav button (Manage Tags) within the footer.
    const firstFooterLink = nav.locator(`${SHELL_PARTS.navFooter} ${SHELL_PARTS.navFooterLink}`).first()
    const vBox = await version.boundingBox()
    const lBox = await firstFooterLink.boundingBox()
    expect(vBox!.y).toBeLessThan(lBox!.y)
  }
  await closeNav(page)

  await gotoDocumentList(page)
  const docVersion = (await openNav(page)).locator(SHELL_PARTS.appVersion)
  if (SHELL === 'old') await expect(docVersion).toHaveCount(0)
  else await expect(docVersion).toHaveText(/^v\d+\.\d+\.\d+/)
  await closeNav(page)
})
