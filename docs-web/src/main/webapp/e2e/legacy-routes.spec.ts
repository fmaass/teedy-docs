import { test, expect } from './fixtures'
import {
  unique,
  deleteDocApi,
  gotoRaw,
  expectRouteReady,
  ROUTE_ROOT,
  expectShell,
  expectNoShell,
} from './helpers'

// Addresses the SPA does not route itself used to render an empty shell: no view, no error,
// no way out. Two kinds are covered — short links other tools build (`#/document/<id>`) and
// the password-reset link the server still mails (`#/passwordreset/<key>`), which both have a
// real destination, and anything else, which gets a not-found page with a way back.

async function seedDoc(page: import('@playwright/test').Page, title: string): Promise<string> {
  const res = await page.request.put('/api/document', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    data: new URLSearchParams([['title', title], ['language', 'eng']]).toString(),
  })
  expect(res.ok(), 'seeding the document succeeded').toBeTruthy()
  return (await res.json()).id as string
}

test('a #/document/<id> link opens that document', async ({ page, cleanup }) => {
  const title = unique('legacy-link')
  const id = await seedDoc(page, title)
  cleanup.defer('purge the seeded document', () => deleteDocApi(page.request, id))

  // raw: the requested address redirects, so its own hash is deliberately not the landing one.
  await gotoRaw(page, `/#/document/${id}`)
  await expectRouteReady(page, `/#/document/view/${id}/content`, ROUTE_ROOT.documentContent)
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
})

test('an unknown address shows a not-found page that leads back to the documents', async ({
  page,
}) => {
  await gotoRaw(page, '/#/no-such-page')
  const notFound = page.locator('.not-found-page')
  await expect(notFound).toBeVisible()
  await expect(notFound.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  // The app shell stays mounted, so the user keeps the navigation as well as the link below.
  await expectShell(page)

  await notFound.getByRole('link', { name: 'Back to documents' }).click()
  await expectRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
})

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('an unknown address still goes to the login page, as before', async ({ page }) => {
    // raw: a nav-guard bounce — the landing route is deliberately not the requested one.
    await gotoRaw(page, '/#/no-such-page')
    await expect(page.locator(ROUTE_ROOT.login)).toBeVisible()
    await expectNoShell(page)
    await expect(page.locator('.not-found-page')).toHaveCount(0)
  })

  test('the mailed #/passwordreset/<key> link opens the password-reset form', async ({ page }) => {
    // raw: the requested address redirects, so its own hash is deliberately not the landing one.
    await gotoRaw(page, '/#/passwordreset/not-a-real-key')
    await expect
      .poll(() => new URL(page.url()).hash)
      .toBe('#/password-reset/not-a-real-key')
    await expect(page.locator('.teedy-login-brand').getByText('Set new password')).toBeVisible()
    await expect(page.locator('#reset-pass')).toBeVisible()
    await expectNoShell(page)
  })
})
