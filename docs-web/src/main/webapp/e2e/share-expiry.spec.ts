import { test, expect } from './fixtures'
import {
  unique,
  createDocument,
  confirmDanger,
  deleteDocApi,
  expectShell,
  ROUTE_ROOT,
  gotoRouteReady,
} from './helpers'
import { enterNewShell } from './shell'

// A share link with a last day, in the new shell: the owner picks it from the calendar when creating the link,
// sees it, lets the link expire, and removes the last day again. An anonymous visitor follows the link each
// time: in the same tab without a reload (the app must ask the server again), after a reload, and in a fresh
// browser. The days picked are a month or more from today, so no time zone between the browser and the server
// can move them across the boundary.

/** The day `monthsAhead` months from now, as the permissions tab shows it in English. */
function shownDay(monthsAhead: number, day: number): string {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth() + monthsAhead, day).toLocaleDateString('en', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

test('a share link with a last day works until it expires, and again once the last day is removed', async ({
  page,
  browser,
  request,
  cleanup,
}) => {
  await enterNewShell(page.context())
  const title = unique('share-expiry')
  const { id } = await createDocument(page, title, { description: 'Shared until a last day.' })
  cleanup.defer('purge the document', () => deleteDocApi(request, id))

  await gotoRouteReady(page, `/#/document/view/${id}/permissions`, ROUTE_ROOT.documentPermissions)
  await expectShell(page)
  await expect(page.locator('[data-shell]')).toHaveAttribute('data-shell', 'new')

  const calendar = page.locator('.p-datepicker-panel')
  const pickDay = async (field: string, months: number, day: number) => {
    // The field takes no typing: a day that does not parse would have left the link without a last day.
    await expect(page.locator(field)).toHaveAttribute('readonly', '')
    await page.locator(field).click()
    for (let i = 0; i < Math.abs(months); i++) {
      await calendar.getByRole('button', { name: months > 0 ? 'Next Month' : 'Previous Month' }).click()
    }
    await calendar.locator(`td[aria-label="${day}"]:not([data-p-other-month="true"])`).click()
    await expect(calendar).toHaveCount(0)
  }

  // Create a link that works through the 28th of next month.
  await page.getByPlaceholder('Link name (optional)').fill('expiring-link')
  await pickDay('#share-expiry-new', 1, 28)
  await page.getByRole('button', { name: 'Create link' }).click()
  await expect(page.getByText('Share link created')).toBeVisible()

  const row = page.locator('.share-row', { hasText: 'expiring-link' })
  await expect(row.locator('.share-expiry')).toHaveText(`Works through ${shownDay(1, 28)}`)
  const shareUrl = await row.locator('.share-url').innerText()
  const shareId = shareUrl.split('/share/')[1].split('/')[1]

  const anonContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the anonymous context', () => anonContext.close())
  const anonPage = await anonContext.newPage()
  await gotoRouteReady(anonPage, shareUrl.substring(shareUrl.indexOf('#')), ROUTE_ROOT.shareView)
  await expect(anonPage.getByRole('heading', { name: title })).toBeVisible()

  // The visitor leaves for another page of the same tab, still within the time the app keeps data fresh.
  await anonPage.evaluate(() => {
    window.location.hash = '#/login'
  })
  await expect(anonPage.locator('.teedy-login')).toBeVisible()

  // Move the last day into the past: the owner still sees the link, marked as expired. The calendar opens on
  // the saved last day, next month, so two months back is last month.
  await row.getByRole('button', { name: 'Change last day' }).click()
  await pickDay(`#share-expiry-${shareId}`, -2, 1)
  await row.getByRole('button', { name: 'Save last day' }).click()
  await expect(page.getByText('Last day saved')).toBeVisible()
  await expect(row.locator('.share-expired')).toHaveText(`Expired after ${shownDay(-1, 1)}`)

  // Back in the same tab, without a reload: what was shown before must not come back from the cache.
  await anonPage.goBack()
  await expect(anonPage.getByText('This shared document is no longer available.')).toBeVisible()
  await expect(anonPage.getByRole('heading', { name: title })).toHaveCount(0)

  await anonPage.reload()
  await expect(anonPage.getByText('This shared document is no longer available.')).toBeVisible()
  await expect(anonPage.getByRole('heading', { name: title })).toHaveCount(0)

  const freshContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the fresh context', () => freshContext.close())
  const freshPage = await freshContext.newPage()
  await gotoRouteReady(freshPage, shareUrl.substring(shareUrl.indexOf('#')), ROUTE_ROOT.shareView)
  await expect(freshPage.getByText('This shared document is no longer available.')).toBeVisible()
  await expect(freshPage.getByRole('heading', { name: title })).toHaveCount(0)

  // Without a last day the same link works again.
  await row.getByRole('button', { name: 'Never expire' }).click()
  await expect(page.getByText('The link no longer expires')).toBeVisible()
  await expect(row.locator('.share-expiry')).toHaveText('Never expires')
  await anonPage.reload()
  await expect(anonPage.getByRole('heading', { name: title })).toBeVisible()

  await row.getByRole('button', { name: 'Revoke link' }).click()
  await confirmDanger(page)
  await expect(page.getByText('No active share links.')).toBeVisible()
})
