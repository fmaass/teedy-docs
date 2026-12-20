import { test, expect, type Page } from './fixtures'
import { expectResponseOk, expectShell, gotoRouteReady, ROUTE_ROOT, unique } from './helpers'
import { enterNewShell } from './shell'

// How the settings pages of the new shell save. A card with a Save keeps what was stored over a reload,
// keeps the input of a refused save and says why, and asks before unsaved input is left. A reset of a
// branding image asks first. Every switch has a name. The old shell keeps its behaviour, so this is asked
// for here whichever shell the run is for.
test.beforeEach(({ page }) => enterNewShell(page.context()))

async function openBranding(page: Page): Promise<void> {
  await gotoRouteReady(page, '/#/settings/branding', ROUTE_ROOT.settingsBranding)
  await expectShell(page)
  await expect(page.getByRole('heading', { level: 1, name: 'Branding' })).toBeVisible()
}

const identitySave = (page: Page) =>
  page.locator('.p-card').filter({ has: page.locator('#branding-app-name') }).getByRole('button', { name: 'Save', exact: true })

test('a saved application name is still there after a reload', async ({ page, request, cleanup }) => {
  cleanup.defer('clear the application name', async () =>
    expectResponseOk(await request.post('/api/theme', { form: { name: '' } }), 'clear the application name'),
  )
  const name = unique('Files').slice(0, 30)
  await openBranding(page)
  await page.locator('#branding-app-name').fill(name)
  await identitySave(page).click()
  await expect(page.getByText('Branding saved')).toBeVisible()

  await page.reload()
  await expectShell(page)
  await expect(page.locator('#branding-app-name')).toHaveValue(name)
})

test('a refused save keeps the input, says why, and the page asks before it is left', async ({ page }) => {
  await page.route('**/api/theme', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 400,
          contentType: 'application/json',
          body: JSON.stringify({ type: 'ValidationError', message: 'Refused by the server' }),
        })
      : route.fallback(),
  )
  await openBranding(page)
  await page.locator('#branding-app-name').fill('Refused name')
  await identitySave(page).click()
  await expect(page.getByText('ValidationError: Refused by the server')).toBeVisible()
  await expect(page.locator('#branding-app-name')).toHaveValue('Refused name')

  await page.evaluate(() => {
    window.location.hash = '#/settings'
  })
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('Discard unsaved changes?')
  await question.getByRole('button', { name: 'Keep editing' }).click()
  await expect(question).toBeHidden()
  await expect(page).toHaveURL(/#\/settings\/branding$/)
  await expect(page.locator('#branding-app-name')).toHaveValue('Refused name')
})

test('resetting a branding image asks first, and Cancel resets nothing', async ({ page }) => {
  const deletes: string[] = []
  page.on('request', (r) => {
    if (r.method() === 'DELETE' && r.url().includes('/api/theme/image/')) deletes.push(r.url())
  })
  await openBranding(page)
  await expect(page.locator('.p-card').filter({ has: page.locator('.image-row') })).toContainText(
    'Changes here take effect at once.',
  )
  await page.getByRole('button', { name: 'Reset Favicon' }).click()
  const question = page.getByRole('alertdialog')
  await expect(question).toContainText('Remove the uploaded favicon and show the bundled one again?')
  await question.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(question).toBeHidden()
  expect(deletes).toEqual([])
})

test('the OCR, LDAP and mail import switches have names, and the OCR card says it applies at once', async ({ page }) => {
  await gotoRouteReady(page, '/#/settings/config', ROUTE_ROOT.settingsConfig)
  await expectShell(page)
  await expect(page.getByRole('switch', { name: 'OCR (Optical Character Recognition)' })).toBeVisible()
  await expect(page.locator('.p-card').filter({ has: page.locator('.ocr-toggle') })).toContainText(
    'Changes here take effect at once.',
  )

  await gotoRouteReady(page, '/#/settings/ldap', ROUTE_ROOT.settingsLdap)
  await expect(page.getByRole('switch', { name: 'LDAP authentication' })).toBeVisible()

  await gotoRouteReady(page, '/#/settings/inbox', ROUTE_ROOT.settingsInbox)
  await expect(page.getByRole('switch', { name: 'Mail import' })).toBeVisible()
})

test('a page opened again keeps what another tab saved since, when it saves another field', async ({ page, request, cleanup }) => {
  cleanup.defer('clear the application name and the brand colour', async () =>
    expectResponseOk(await request.post('/api/theme', { form: { name: '', main_color: '' } }), 'clear the name and colour'),
  )
  await openBranding(page)
  await expect(identitySave(page)).toBeEnabled()
  // Another tab stores a name while this one still has the earlier read cached.
  const name = unique('Other').slice(0, 30)
  expectResponseOk(await request.post('/api/theme', { form: { name } }), 'store a name from elsewhere')
  // Away and back inside the app, so the earlier read is still cached; a reload would start afresh.
  await page.evaluate(() => (location.hash = '#/settings'))
  await expect(page.locator(ROUTE_ROOT.settingsHub)).toBeVisible()
  await page.evaluate(() => (location.hash = '#/settings/branding'))
  await expect(page.locator(ROUTE_ROOT.settingsBranding)).toBeVisible()
  await expect(page.locator('#branding-app-name')).toHaveValue(name)
  await page.locator('#branding-main-color').fill('#336699')
  await identitySave(page).click()
  await expect(page.getByText('Branding saved')).toBeVisible()
  const stored = await request.get('/api/theme')
  expect((await stored.json()).name).toBe(name)
})

test('switching the interface with a typed password change asks first, and keeping it stays', async ({ page }) => {
  await gotoRouteReady(page, '/#/settings/account', ROUTE_ROOT.settingsAccount)
  await expectShell(page)
  await page.locator('#account-new-pass').fill('a new password 1')
  await page.locator('#account-new-shell').click()
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toContainText('Discard unsaved changes?')
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expectShell(page)
  await expect(page.locator('#account-new-shell')).toBeChecked()
  await expect(page.locator('#account-new-pass')).toHaveValue('a new password 1')
  expect(await page.evaluate(() => localStorage.getItem('teedy-shell'))).toBe('new')
})
