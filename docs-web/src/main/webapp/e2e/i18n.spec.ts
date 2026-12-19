import { test, expect } from './fixtures'
import {
  ROUTE_ROOT,
  deleteDocApi,
  expectResponseOk,
  expectRouteReady,
  gotoRaw,
  gotoRouteReady,
  unique,
} from './helpers'
import { SHELL } from './shell'

// UI language switch (vue-i18n) via the REAL Settings → Account language control.
// Proves the whole loop: selecting Deutsch swaps rendered strings to German, the
// choice persists across a reload (localStorage 'teedy-locale'), and switching back
// to English restores them. The asserted German strings are copied verbatim from
// src/locale/de.json (ui.account.title = "Benutzerkonto", ui.account.appearance =
// "Darstellung", ui.account.language = "Sprache"), so a broken lazy-load or a missing
// key would fail this test — it is not asserting against itself.
//
// The account page is the switch's own screen, so its labels are the most direct
// evidence the active locale changed. We assert the h1 heading and the two unique
// section labels (the "Change password" string appears twice on this page — the section
// title AND the default-password banner CTA — so we avoid it). We restore English at the
// end (and in a deferred cleanup step) so the shared admin storageState does not leak
// German into later specs.

const EN = { title: 'User account', appearance: 'Appearance' }
const DE = { title: 'Benutzerkonto', appearance: 'Darstellung' }

async function selectLanguage(page: import('@playwright/test').Page, optionLabel: string): Promise<void> {
  await page.locator('#account-locale').click()
  await page.getByRole('option', { name: optionLabel, exact: true }).click()
}

test('switching the UI language to German and back updates and persists rendered strings', async ({ page, cleanup }) => {
  // The Appearance section title (h3.section-title, first card) is a unique element on
  // this page — scope to it so a repeated string elsewhere can never make the match
  // ambiguous.
  const appearanceTitle = (page: import('@playwright/test').Page) =>
    page.locator('.section-title').first()

  await gotoRouteReady(page, '/#/settings/account', ROUTE_ROOT.settingsAccount)

  // Guard against leaking a non-English locale into later specs if an assertion below
  // failed after the switch. Registered once the app document exists (localStorage is
  // unreachable on about:blank) and before the switch it undoes.
  cleanup.defer('restore the English UI locale for later specs', () =>
    page.evaluate(() => localStorage.setItem('teedy-locale', 'en')),
  )

  // Baseline: English renders (h1 heading + the Appearance section title).
  await expect(page.getByRole('heading', { name: EN.title })).toBeVisible()
  await expect(appearanceTitle(page)).toHaveText(EN.appearance)

  // Switch to Deutsch → German strings render on the same screen.
  await selectLanguage(page, 'Deutsch')
  await expect(page.getByRole('heading', { name: DE.title })).toBeVisible()
  await expect(appearanceTitle(page)).toHaveText(DE.appearance)

  // Persistence: a full reload must keep German (localStorage-backed locale).
  await page.reload()
  await expect(page.getByRole('heading', { name: DE.title })).toBeVisible()
  await expect(appearanceTitle(page)).toHaveText(DE.appearance)

  // Switch back to English → restoration (heading + section title both English again).
  await selectLanguage(page, 'English')
  await expect(page.getByRole('heading', { name: EN.title })).toBeVisible()
  await expect(appearanceTitle(page)).toHaveText(EN.appearance)
})

// TEEDY-240: with the UI in German, the document list still printed "Sep 10, 2026" and
// "English", because dates followed the browser's locale and language names came from a
// fixed English table. The probe document is created with a fixed create_date (noon UTC,
// so the calendar day holds in any runner timezone) and found through the search route, so
// no other document can push it off the first page. The expected strings are the German
// CLDR forms, typed out rather than computed with Intl in the test.
test('the German UI shows document dates and language names in German (TEEDY-240)', async ({
  page,
  request,
  cleanup,
}) => {
  const title = unique('delocale')
  const res = await request.put('/api/document', {
    form: { title, language: 'eng', create_date: String(Date.UTC(2026, 8, 10, 12, 0, 0)) },
  })
  await expectResponseOk(res, 'create the German-locale probe document')
  const docId = (await res.json()).id as string
  cleanup.defer('purge the German-locale probe document', () => deleteDocApi(request, docId))

  await gotoRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  cleanup.defer('restore the English UI locale for later specs', () =>
    page.evaluate(() => localStorage.setItem('teedy-locale', 'en')),
  )
  await page.evaluate(() => localStorage.setItem('teedy-locale', 'de'))

  const listUrl = `/#/document?search=${title}`
  await gotoRaw(page, listUrl)
  await page.reload()
  await expectRouteReady(page, listUrl, ROUTE_ROOT.documentList)

  const row = page.locator('.doc-table tr:visible', { hasText: title })
  await expect(row).toHaveCount(1)
  await expect(row.locator('.doc-lang')).toHaveText('Englisch')
  await expect(row.locator('.doc-meta', { hasText: '2026' })).toHaveText('10. Sept. 2026')

  const viewUrl = `/#/document/view/${docId}/content`
  await gotoRaw(page, viewUrl)
  await expectRouteReady(page, viewUrl, ROUTE_ROOT.documentContent)
  await expect(page.locator('.lang-badge')).toHaveText('Englisch')
  await expect(page.locator('.doc-header-meta')).toContainText('10. September 2026')
  const ownWords = SHELL === 'new' ? /^Kontomenü: / : /^Abmelden$/
  await expect(page.getByRole('button', { name: ownWords })).toBeVisible()
})
