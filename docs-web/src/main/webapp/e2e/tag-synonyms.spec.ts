import { test, expect, type Page } from './fixtures'
import type { Locator } from '@playwright/test'
import {
  unique,
  uniqueTag,
  login,
  deleteDocApi,
  deleteTagByNameApi,
  deleteUserApi,
  ROUTE_ROOT,
  gotoRouteReady,
  gotoRaw,
  expectRouteReady,
  deleteTagApi,
  openNav,
  closeNav,
  isMobileViewport,
} from './helpers'

// #280 — a tag can carry synonyms, and a synonym is a second name FOR THAT TAG: it finds the
// tag's documents in search, it offers the tag in a tag input, and it never crosses a permission
// boundary. This spec walks the reporter's own flow end to end and then checks the boundary:
//
//   1. give a tag a synonym on its edit page,
//   2. type the SYNONYM in the document editor's tag field and get the TAG offered, labelled
//      with the reason,
//   3. take that option and save — the document carries the CANONICAL tag,
//   4. search `tag:<synonym>` and find the document,
//   5. a second account, which cannot read that tag, resolves the same word to nothing.
//
// Everything the spec needs it creates itself: its own tag names, its own document, its own
// second user. It never asserts against tags or documents it did not make.

async function createTag(page: Page, name: string): Promise<void> {
  await gotoRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  await page.getByPlaceholder('Tag name').fill(name)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.locator('.tag-tree').getByText(name, { exact: true })).toBeVisible()
}

/** Open a tag's edit page from the management tree. */
async function openTagEdit(page: Page, name: string): Promise<void> {
  await gotoRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  await page.locator('.tag-tree').getByText(name, { exact: true }).click()
  await expect(page).toHaveURL(/#\/tag\//)
  await expect(page.locator('#tag-synonym')).toBeVisible()
}

async function addSynonym(page: Page, synonym: string): Promise<void> {
  await page.locator('#tag-synonym').fill(synonym)
  await page.locator('.synonym-row').getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('.synonym-chip', { hasText: synonym })).toBeVisible()
}

/**
 * A full app reload. Hash-route navigation is a same-document change, so the SPA's cached tag
 * list (staleTime 60s) would answer from memory — and a synonym that has just been saved has to
 * reach the tag INPUTS, not only the form that wrote it.
 */
async function freshGoto(p: Page, url: string, routeRoot: string): Promise<void> {
  await gotoRaw(p, url)
  await p.reload()
  await expectRouteReady(p, url, routeRoot)
}

// --- The tag picker, hardened the way its three sibling specs already are -----------------
//
// TEEDY-151: this step — click the option the typed SYNONYM offers — timed out on the mobile
// projection in roughly one scheduled run in five, with no product defect behind it. The
// picker's overlay is portaled to <body>, so the option a click aims at does not live inside
// the field that opened it, and the filtered list is WIDER than the 393 px mobile viewport
// (`.p-multiselect-option` is `white-space: nowrap`, and this spec's option carries both names:
// "<tag> (via <synonym>)"). Filling the filter therefore re-anchors the panel to the viewport's
// left edge (`inset-inline-start: 40px` -> `0px`, and in one failing run from ABOVE the field to
// below it) and widens it past the viewport — measured on the same image: 310.6 px -> 438.6 px,
// document scrollWidth 439 against a 393 px client width — which expands the layout viewport
// under the visual one (window.innerWidth 393 -> 439, innerHeight 727 -> 813 locally; 393 -> 451
// -> 458 in CI). The failing click's hit test then resolved onto the multiselect TRIGGER's own
// label, ~100 px above the option, on every one of its twenty retries.
//
// Playwright's actionability retry turns all of that into a bare timeout, which is why the
// mechanism only ever showed up in an error tail. The three guards below are the ones the
// siblings that do NOT flake already carry:
//
//   * the overlay is the search scope (tags.spec.ts) — the option and the filter box are read
//     through `.p-multiselect-overlay`, so nothing else in the document can answer for them,
//   * the option's own centre is hit-tested before the click (bulk.spec.ts) — an interception
//     is NAMED rather than left to a 10 s actionability timeout,
//   * the picker is opened only when it is not already open (tag-create-panel.spec.ts) —
//     clicking the field TOGGLES the overlay, and PrimeVue defers the close by a macrotask.

/**
 * Open the document form's tag picker, but only if its overlay is not already up: clicking the
 * field TOGGLES it, and a second unconditional click reads as "still open" for long enough to
 * type into, then tears the overlay down under the assertions (tag-create-panel.spec.ts:66-74).
 * The overlay is portaled to <body>, not nested in the field, and it is what the caller reads
 * the filter box and the options through.
 */
async function openTagPicker(page: Page): Promise<Locator> {
  const overlay = page.locator('.p-multiselect-overlay')
  if (!(await overlay.isVisible())) {
    await page.locator('#edit-tags').click()
  }
  await expect(overlay).toBeVisible()
  return overlay
}

/**
 * Click an option in the tag picker, hit-testing its centre first and NAMING whatever would
 * receive the click instead (bulk.spec.ts:38-60). A beat while the overlay finishes moving is
 * retried away by the poll; a genuine overlap never resolves and reports the offending element
 * — the trigger, a toast, the drawer — instead of a bare "locator.click: Timeout 10000ms".
 *
 * The poll also refuses to click while the LAYOUT VIEWPORT is still changing size, which is the
 * state every observed failure clicked into: the widened panel pushed window.innerWidth/
 * innerHeight from 448x829 to 451x835 and from 451x835 to 458x848 in the two CI traces, and from
 * 456x842 to 456x844 in the local reproduction — each time between the start of the click and its
 * first hit test. Two equal consecutive samples mean the page has stopped resizing under it.
 */
async function clickOptionUnobstructed(option: Locator, what: string): Promise<void> {
  await expect(option).toBeVisible()
  await option.scrollIntoViewIfNeeded()
  let previous = ''
  await expect
    .poll(
      async () => {
        const state = await option.evaluate((el) => {
          const box = el.getBoundingClientRect()
          const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
          const viewport = `${window.innerWidth}x${window.innerHeight}`
          const known = [
            '.p-multiselect-overlay',
            '.tag-multiselect',
            '.p-multiselect',
            '.p-toast',
            '.p-drawer',
            '.p-dialog',
          ]
          if (!hit) return { viewport, receives: 'nothing (the option is outside the viewport)' }
          if (el.contains(hit)) return { viewport, receives: 'self' }
          const owner = known.find((selector) => hit.closest(selector))
          return {
            viewport,
            receives: owner ?? `${hit.tagName.toLowerCase()}[class="${hit.getAttribute('class') ?? ''}"]`,
          }
        })
        const settled = state.viewport === previous
        const before = previous
        previous = state.viewport
        return settled
          ? state.receives
          : `the layout viewport is still resizing (${before || 'first sample'} -> ${state.viewport})`
      },
      { message: `what receives a click at the centre of the ${what} option` },
    )
    .toBe('self')
  // The poll above IS the interception check, so the built-in one is skipped rather than left to
  // fail the click for 10 s. Playwright's own hit test reads `elementFromPoint` at a point it has
  // already mapped into the VISUAL viewport, while the option's rect is in the LAYOUT one — and
  // once the widened panel has pushed those apart (456 CSS px of layout inside 393 px of visual)
  // the two disagree by that ratio: the probe lands ~110 px high, on the trigger's own label, and
  // stays there for every retry. The pointer itself is dispatched correctly, and what it selected
  // is proven downstream, where the saved document has to carry the CANONICAL tag as a chip —
  // the same shape as the force-clicks in saved-filters.spec.ts and bulk.spec.ts.
  await option.click({ force: true })
}

test('a synonym offers and finds its canonical tag, and never crosses a permission boundary', async ({
  page,
  browser,
  cleanup,
}) => {
  const tagName = uniqueTag('syn-tag')
  const synonym = uniqueTag('syn-alt')
  const docTitle = unique('syn-doc')
  const username = unique('synuser').replace(/[^a-z0-9]/gi, '').toLowerCase()
  const email = `${username}@example.com`
  const password = 'Password1e2e'

  // --- Admin: a tag, and a synonym on it ---
  await createTag(page, tagName)
  cleanup.defer('delete the tag', () => deleteTagByNameApi(page.request, tagName))
  await openTagEdit(page, tagName)
  await addSynonym(page, synonym)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Tag updated')).toBeVisible()

  // It is STORED, not merely on screen: a reload re-reads the tag from the server.
  await page.reload()
  await expect(page.locator('.synonym-chip', { hasText: synonym })).toBeVisible()

  // --- Admin: the document editor's tag field offers the TAG for the typed SYNONYM ---
  await freshGoto(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await page.locator('#edit-title').fill(docTitle)
  const overlay = await openTagPicker(page)
  await overlay.locator('input.tp-filter-input').fill(synonym)
  // The option is the CANONICAL tag, and it says why it is being offered. Read through the
  // overlay, so it is THIS picker's option rather than any other listbox in the document.
  const viaOption = overlay.getByRole('option', { name: `${tagName} (via ${synonym})` })
  await expect(viaOption).toBeVisible()
  await clickOptionUnobstructed(viaOption, 'synonym-matched tag')
  await page.keyboard.press('Escape')

  // What was assigned is the canonical tag — the chip carries the tag's own name.
  await expect(page.locator('#edit-tags').getByText(tagName, { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page).toHaveURL(/#\/document\/view\//)
  const docId = page.url().split('/document/view/')[1].split(/[/?#]/)[0]
  cleanup.defer('purge the tagged document', () => deleteDocApi(page.request, docId))

  // --- Admin: searching the synonym finds the document the canonical tag is on ---
  await freshGoto(page, '/#/document', ROUTE_ROOT.documentList)
  const search = page.getByPlaceholder('Search')
  await search.fill(`tag:${synonym}`)
  await expect(page.getByText(docTitle, { exact: true })).toBeVisible()
  // ...and so does the canonical name, which the synonym has not replaced.
  await search.fill(`tag:${tagName}`)
  await expect(page.getByText(docTitle, { exact: true })).toBeVisible()
  await search.fill('')

  // --- A second account, with no access to that tag ---
  await gotoRouteReady(page, '/#/settings/users', ROUTE_ROOT.settingsUsers)
  await page.getByRole('button', { name: 'Add user' }).click()
  const userDialog = page.getByRole('dialog', { name: 'Add user' })
  await userDialog.locator('#add-user-name').fill(username)
  await userDialog.locator('#add-user-email').fill(email)
  await userDialog.locator('#add-user-pass').fill(password)
  await userDialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByText('User created')).toBeVisible()
  cleanup.defer('delete the second user', () => deleteUserApi(page.request, username))

  const userCtx = await browser.newContext({ storageState: { cookies: [], origins: [] } })
  cleanup.defer('close the second user context', () => userCtx.close())
  const userPage = await userCtx.newPage()
  await login(userPage, username, password)

  // The word resolves to NOTHING for them: a synonym must not be a way to reach a tag — or a
  // document — the account cannot see. (An unresolvable tag term returns no documents at all,
  // which is what makes the absence of the title meaningful rather than merely unfiltered.)
  await freshGoto(userPage, '/#/document', ROUTE_ROOT.documentList)
  await userPage.getByPlaceholder('Search').fill(`tag:${synonym}`)
  await expect(userPage.getByText(docTitle, { exact: true })).toHaveCount(0)
  await expect(userPage.getByText(tagName, { exact: true })).toHaveCount(0)
})

test('a synonym that is already another tag name is refused at save, naming the conflict', async ({
  page,
  cleanup,
}) => {
  const targetTag = uniqueTag('syncol-a')
  const otherTag = uniqueTag('syncol-b')

  await createTag(page, targetTag)
  cleanup.defer('delete the edited tag', () => deleteTagByNameApi(page.request, targetTag))
  await createTag(page, otherTag)
  cleanup.defer('delete the conflicting tag', () => deleteTagByNameApi(page.request, otherTag))

  await openTagEdit(page, targetTag)
  await page.locator('#tag-synonym').fill(otherTag)

  // The form warns BEFORE the save — the reporter asked to see the word is taken while typing.
  await expect(page.locator('.synonym-notice.warn')).toContainText(otherTag)

  // The save is still the authority, and it refuses by NAME rather than with a generic failure.
  await page.locator('.synonym-row').getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Failed to update tag')).toBeVisible()
  await expect(page.locator('.p-toast')).toContainText(otherTag)

  // Nothing was stored: a reload comes back with no chips at all.
  await page.reload()
  await expect(page.locator('.synonym-chip')).toHaveCount(0)
})

// TEEDY-153 — the swap #280 deferred. A synonym chip carries a "make this the main name" action:
// the two words trade places in the form, and the page's ordinary Save stores both in the ONE tag
// write the server already accepts. What has to survive it is everything that pointed at the tag —
// the tag itself is only renamed, so the document tagged under the OLD main name is still tagged,
// and the old word goes on finding it as a synonym.
test('a synonym can be made the main name, and the demoted name keeps finding the tag', async ({
  page,
  cleanup,
}) => {
  const tagName = uniqueTag('synswap-was')
  const synonym = uniqueTag('synswap-now')
  const docTitle = unique('synswap-doc')

  // The tag is deleted under whichever name it ends the run with; the other lookup finds nothing
  // and is a no-op.
  await createTag(page, tagName)
  cleanup.defer('delete the tag under its original name', () =>
    deleteTagByNameApi(page.request, tagName),
  )
  cleanup.defer('delete the tag under its promoted name', () =>
    deleteTagByNameApi(page.request, synonym),
  )

  await openTagEdit(page, tagName)
  await addSynonym(page, synonym)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Tag updated')).toBeVisible()

  // --- A document tagged under the tag's ORIGINAL main name, before the swap ---
  await freshGoto(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await page.locator('#edit-title').fill(docTitle)
  const picker = await openTagPicker(page)
  await picker.locator('input.tp-filter-input').fill(tagName)
  await clickOptionUnobstructed(picker.getByRole('option', { name: tagName }), 'canonical tag')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page).toHaveURL(/#\/document\/view\//)
  const docId = page.url().split('/document/view/')[1].split(/[/?#]/)[0]
  cleanup.defer('purge the tagged document', () => deleteDocApi(page.request, docId))

  // --- The swap itself: one click on the chip, then the page's own Save ---
  await freshGoto(page, '/#/tag', ROUTE_ROOT.tagList)
  await openTagEdit(page, tagName)
  await page.locator('.synonym-chip', { hasText: synonym }).locator('.synonym-promote').click()

  // Both fields change at once, and the notice says so — the Name field is above the chips and
  // could otherwise change unseen.
  await expect(page.locator('#tag-name')).toHaveValue(synonym)
  await expect(page.locator('.synonym-chip', { hasText: tagName })).toBeVisible()
  await expect(page.locator('.synonym-chip', { hasText: synonym })).toHaveCount(0)
  await expect(page.locator('.synonym-swap-notice')).toContainText(synonym)
  await expect(page.locator('.synonym-swap-notice')).toContainText(tagName)

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Tag updated')).toBeVisible()

  // It is STORED, and it reached the tag list the whole app resolves against: a full reload busts
  // the 60 s cache the SPA would otherwise answer the tree and the tag inputs from.
  await freshGoto(page, '/#/tag', ROUTE_ROOT.tagList)
  await page.locator('.tag-tree').getByText(synonym, { exact: true }).click()
  await expect(page.locator('#tag-synonym')).toBeVisible()
  await expect(page.locator('#tag-name')).toHaveValue(synonym)
  await expect(page.locator('.synonym-chip', { hasText: tagName })).toBeVisible()

  // The demoted word is a synonym now, so the tag input offers the tag under its NEW name and
  // says which word matched.
  await freshGoto(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  const swappedPicker = await openTagPicker(page)
  await swappedPicker.locator('input.tp-filter-input').fill(tagName)
  await expect(
    swappedPicker.getByRole('option', { name: `${synonym} (via ${tagName})` }),
  ).toBeVisible()
  await page.keyboard.press('Escape')

  // And the document tagged before the swap is still the tag's document, under either word: the
  // swap renamed the tag it already carried rather than moving it to another one.
  await freshGoto(page, '/#/document', ROUTE_ROOT.documentList)
  const search = page.getByPlaceholder('Search')
  await search.fill(`tag:${tagName}`)
  await expect(page.getByText(docTitle, { exact: true })).toBeVisible()
  await search.fill(`tag:${synonym}`)
  await expect(page.getByText(docTitle, { exact: true })).toBeVisible()
  await search.fill('')
})

// TEEDY-154 — the other half of the swap. A synonym chip carries a "split into its own tag"
// action: one server call takes the word off this tag and makes it a tag of its own. What the
// confirmation has to state, because nobody could see it coming, is that the DOCUMENTS DO NOT
// MOVE — nothing records which name a document was tagged through, so they stay on the tag they
// are on and the new tag starts empty.
test('a synonym can be split into its own tag, and the documents stay on the original', async ({
  page,
  cleanup,
}) => {
  const tagName = uniqueTag('synsplit-root')
  const synonym = uniqueTag('synsplit-alt')
  const docTitle = unique('synsplit-doc')

  await createTag(page, tagName)
  cleanup.defer('delete the original tag', () => deleteTagByNameApi(page.request, tagName))
  cleanup.defer('delete the tag the split created', () =>
    deleteTagByNameApi(page.request, synonym),
  )

  await openTagEdit(page, tagName)
  await addSynonym(page, synonym)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Tag updated')).toBeVisible()

  // --- A document on the tag, filed before the split ---
  await freshGoto(page, '/#/document/add', ROUTE_ROOT.documentEdit)
  await page.locator('#edit-title').fill(docTitle)
  const picker = await openTagPicker(page)
  await picker.locator('input.tp-filter-input').fill(tagName)
  await clickOptionUnobstructed(picker.getByRole('option', { name: tagName }), 'canonical tag')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page).toHaveURL(/#\/document\/view\//)
  const docId = page.url().split('/document/view/')[1].split(/[/?#]/)[0]
  cleanup.defer('purge the tagged document', () => deleteDocApi(page.request, docId))

  // --- The split: one click on the chip, then the confirmation ---
  await freshGoto(page, '/#/tag', ROUTE_ROOT.tagList)
  await openTagEdit(page, tagName)
  await page.locator('.synonym-chip', { hasText: synonym }).locator('.synonym-split').click()

  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  // It names both tags and says where the documents end up — the part that cannot be guessed.
  await expect(dialog).toContainText(synonym)
  await expect(dialog).toContainText(tagName)
  await expect(dialog).toContainText('Documents stay')
  await dialog.getByRole('button', { name: 'Yes' }).click()
  await expect(dialog).toBeHidden()

  // The chip is gone from the tag it left, without a Save: the split is its own write.
  await expect(page.locator('.p-toast')).toContainText(synonym)
  await expect(page.locator('.synonym-chip')).toHaveCount(0)

  // It reached the tag list the whole app resolves against: a full reload busts the 60 s cache
  // the SPA would otherwise answer the tree and the tag inputs from.
  await freshGoto(page, '/#/tag', ROUTE_ROOT.tagList)
  await expect(page.locator('.tag-tree').getByText(tagName, { exact: true })).toBeVisible()
  await expect(page.locator('.tag-tree').getByText(synonym, { exact: true })).toBeVisible()

  // The new tag is a tag in its own right: its own name, no synonyms of its own.
  await openTagEdit(page, synonym)
  await expect(page.locator('#tag-name')).toHaveValue(synonym)
  await expect(page.locator('.synonym-chip')).toHaveCount(0)

  // ...and the original kept its name and lost only that one word.
  await freshGoto(page, '/#/tag', ROUTE_ROOT.tagList)
  await openTagEdit(page, tagName)
  await expect(page.locator('#tag-name')).toHaveValue(tagName)
  await expect(page.locator('.synonym-chip')).toHaveCount(0)

  // The document stayed where it was. The split word still RESOLVES — to the new tag — so the
  // empty result is the new tag's own emptiness rather than an unresolvable search term.
  await freshGoto(page, '/#/document', ROUTE_ROOT.documentList)
  const search = page.getByPlaceholder('Search')
  await search.fill(`tag:${tagName}`)
  await expect(page.getByText(docTitle, { exact: true })).toBeVisible()
  await search.fill(`tag:${synonym}`)
  await expect(page.getByText(docTitle, { exact: true })).toHaveCount(0)
  await search.fill('')
})

// #322 — synonyms are VISIBLE: drawn after the tag name in both tag trees behind one shared
// "Show synonyms" switch, found by the trees' type-ahead filter (with a "(via …)" note), and a
// `tag:<synonym>` search says which tag it searched for. A real browser is what computes the
// node's accessible name and description, so those are asserted here and not only in jsdom.
test('synonyms are shown in both tag trees, found by the tree filter, and explained in search', async ({
  page,
  cleanup,
}) => {
  const tagName = uniqueTag('syn-vis')
  const synA = uniqueTag('syn-va')
  const synB = uniqueTag('syn-vb')
  const docTitle = unique('syn-vis-doc')

  const body = new URLSearchParams({ name: tagName, color: '#3399cc' })
  body.append('synonyms', synA)
  body.append('synonyms', synB)
  const tagRes = await page.request.put('/api/tag', {
    data: body.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  })
  expect(tagRes.ok(), 'create the tag with two synonyms').toBeTruthy()
  const tagId = (await tagRes.json()).id as string
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))
  const docRes = await page.request.put('/api/document', {
    form: { title: docTitle, language: 'eng', tags: tagId },
  })
  expect(docRes.ok(), 'create the tagged document').toBeTruthy()
  const docId = (await docRes.json()).id as string
  cleanup.defer('purge the tagged document', () => deleteDocApi(page.request, docId))
  // The server returns synonyms name-ordered; the tree shows them in that order.
  const [first, second] = [synA, synB].sort()

  // --- The sidebar tree of the document list ---
  await freshGoto(page, '/#/document', ROUTE_ROOT.documentList)
  let panel = await openNav(page)
  // The node is still announced by its own content — the tag name and its document count, as
  // before — and never by its synonyms; those are its description.
  const node = panel.locator('.tag-tree').getByRole('button', { name: `${tagName} 1`, exact: true })
  await expect(node).toBeVisible()
  await expect(node).toHaveAccessibleDescription(`Synonyms: ${first}, ${second}`)
  await expect(node.locator('.tag-synonyms')).toHaveText(`= ${first}, ${second}`)
  // The synonyms give way first: the node stays inside the panel that holds it.
  await expectInside(node, panel, 'the node with synonyms')

  // Found by a synonym, and the node says which one — also with synonyms switched off.
  const toggle = panel.locator('.synonym-toggle')
  await toggle.getByText('Show synonyms').click()
  await expect(node.locator('.tag-synonyms')).toHaveCount(0)
  await panel.locator('.tag-tree input.p-tree-filter-input').fill(synB)
  // During the search the note is part of what the node says, as in the tag pickers' options.
  const found = panel.locator('.tag-tree').getByRole('button', { name: `${tagName} (via ${synB}) 1`, exact: true })
  await expect(found).toBeVisible()
  await expect(found.locator('.tag-via')).toHaveText(`(via ${synB})`)
  await panel.locator('.tag-tree input.p-tree-filter-input').fill('')
  await expect(node.locator('.tag-via')).toHaveCount(0)
  await closeNav(page)

  // --- The tag page's tree reads the SAME switch: still off there ---
  await gotoRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  const pageNode = page.locator('.tag-tree .tag-node', { has: page.getByText(tagName, { exact: true }) })
  await expect(pageNode).toBeVisible()
  const pageToggle = page.locator('.tree-toolbar .synonym-toggle')
  await expect(pageToggle.locator('input')).not.toBeChecked()
  await expect(pageNode.locator('.tag-synonyms')).toHaveCount(0)
  await pageToggle.getByText('Show synonyms').click()
  await expect(pageNode.locator('.tag-synonyms')).toHaveText(`= ${first}, ${second}`)
  // The tree item's name is the tag name, whatever the node now shows.
  await expect(page.getByRole('treeitem', { name: tagName, exact: true })).toBeVisible()

  // --- The document search explains the synonym term ---
  await gotoRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  const hint = page.locator('.synonym-hint')
  // While there is nothing to explain the live region takes no room in the address bar.
  await expect(hint).toBeAttached()
  expect((await hint.boundingBox())?.height ?? 0).toBe(0)
  // ...and cancels its share of the bar's 0.5rem row gap.
  expect(await hint.evaluate((el) => getComputedStyle(el).marginTop)).toBe('-8px')
  await page.getByPlaceholder('Search').fill(`tag:${synA}`)
  await expect(page.getByText(docTitle, { exact: true })).toBeVisible()
  await expect(hint).toHaveText(`tag:${synA} searches for the tag “${tagName}” (a synonym)`)
  await page.getByPlaceholder('Search').fill('')
  await expect(hint).toHaveText('')

  // The switch is remembered across a reload, in both trees, in both directions. ON first, as
  // the tag page left it...
  const sidebarNode = async () => {
    const p = await openNav(page)
    const n = p.locator('.tag-tree').getByRole('button', { name: `${tagName} 1`, exact: true })
    // The tree has loaded before anything is said about what the node shows.
    await expect(n).toBeVisible()
    return n
  }
  await page.reload()
  await expect((await sidebarNode()).locator('.tag-synonyms')).toHaveCount(1)
  // ...then OFF, switched in the sidebar: after a reload neither tree shows synonyms.
  panel = await openNav(page)
  await panel.locator('.synonym-toggle').getByText('Show synonyms').click()
  await expect((await sidebarNode()).locator('.tag-synonyms')).toHaveCount(0)
  await closeNav(page)
  await page.reload()
  await expect((await sidebarNode()).locator('.tag-synonyms')).toHaveCount(0)
  await expect((await openNav(page)).locator('.synonym-toggle input')).not.toBeChecked()
  await closeNav(page)
  await gotoRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  await expect(pageNode).toBeVisible()
  await expect(pageNode.locator('.tag-synonyms')).toHaveCount(0)
  await expect(pageToggle.locator('input')).not.toBeChecked()
  // ...and ON again from the tag page survives a reload in both trees.
  await pageToggle.getByText('Show synonyms').click()
  await expect(pageNode.locator('.tag-synonyms')).toHaveCount(1)
  await page.reload()
  await expect(pageNode.locator('.tag-synonyms')).toHaveText(`= ${first}, ${second}`)
  await gotoRouteReady(page, '/#/document', ROUTE_ROOT.documentList)
  await expect((await sidebarNode()).locator('.tag-synonyms')).toHaveCount(1)
  await closeNav(page)
})

// The widest node there can be — a name and a synonym each as long as the server allows (36
// characters), the name with no space to wrap at, the synonym found by the tree filter — on a
// 375 px phone, where the row has the least room.
test('a long synonym found by the tree filter never pushes the name or the delete button out of the row', async ({
  page,
  cleanup,
}) => {
  if (isMobileViewport(page)) await page.setViewportSize({ width: 375, height: 727 })
  const tagName = unbrokenTagName('synlong')
  expect(tagName).toHaveLength(36)
  const longSynonym = (uniqueTag('syn-lv') + 'x'.repeat(36)).slice(0, 36)
  expect(longSynonym).toHaveLength(36)
  const body = new URLSearchParams({ name: tagName, color: '#3399cc' })
  body.append('synonyms', longSynonym)
  const tagRes = await page.request.put('/api/tag', {
    data: body.toString(),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  })
  expect(tagRes.ok(), 'create the tag with a 36-character synonym').toBeTruthy()
  const tagId = (await tagRes.json()).id as string
  cleanup.defer('delete the tag', () => deleteTagApi(page.request, tagId))
  const viaText = `(via ${longSynonym})`

  // --- The sidebar tree (the drawer on a phone) ---
  await freshGoto(page, '/#/document', ROUTE_ROOT.documentList)
  const panel = await openNav(page)
  await panel.locator('.tag-tree input.p-tree-filter-input').fill(longSynonym)
  const row = panel.locator('.tag-tree .tag-tree-node', { has: page.getByText(tagName, { exact: true }) })
  const via = row.locator('.tag-via')
  await expect(via).toBeVisible()
  await expect(via).toHaveAttribute('title', viaText)
  await expectInside(row, panel, 'the sidebar row')
  await expectInside(via, row, 'the via note')
  // On the phone there is no room for the whole note: it is the part that gives way.
  if (isMobileViewport(page)) await expectShortened(via, 'the via note')
  await expectReadable(row.locator('.tag-name'), 'the tag name')
  await closeNav(page)

  // --- The tag page tree ---
  await gotoRouteReady(page, '/#/tag', ROUTE_ROOT.tagList)
  const card = page.locator('.p-card', { has: page.locator('.tag-tree') })
  const pageRow = page.locator('.tag-tree .tag-node', { has: page.getByText(tagName, { exact: true }) })
  // The tree row, not the card: a button pushed past its row's edge can still sit inside the card.
  const treeRow = page.locator('.tag-tree .p-tree-node-content', {
    has: page.locator('.tag-node', { has: page.getByText(tagName, { exact: true }) }),
  })
  const deleteButton = pageRow.locator('.tag-delete-btn')
  // Before any search the name stands alone, with no note beside it to give way first.
  await expectInside(treeRow, card, 'the tag page row')
  await expectInside(deleteButton, treeRow, 'the delete button, before a search')
  // ...and is cut short rather than running on under the count and the button.
  await expectLeftOf(pageRow.locator('.tag-label'), pageRow.locator('.tag-count'), 'the tag name, before a search')
  await page.locator('.tag-tree input.p-tree-filter-input').fill(longSynonym)
  await expect(pageRow.locator('.tag-via')).toHaveAttribute('title', viaText)
  if (isMobileViewport(page)) await expectShortened(pageRow.locator('.tag-via'), 'the via note')
  await expectReadable(pageRow.locator('.tag-label'), 'the tag name')
  // Cut short, the name is still there whole in its tooltip.
  await expect(pageRow.locator('.tag-label')).toHaveAttribute('title', tagName)
  await expectInside(treeRow, card, 'the tag page row')
  await expectInside(deleteButton, treeRow, 'the delete button')
  await expectLeftOf(pageRow.locator('.tag-label'), pageRow.locator('.tag-via'), 'the tag name')
  const box = await deleteButton.boundingBox()
  expect(box!.width, 'the delete button keeps its size').toBeGreaterThanOrEqual(27)
  expect(box!.x + box!.width, 'the delete button is on screen').toBeLessThanOrEqual(page.viewportSize()!.width + 0.5)
})

/** A tag name of the full 36 characters with nothing a line could break at. */
function unbrokenTagName(prefix: string): string {
  return uniqueTag(prefix).replace(/-/g, '_').padEnd(36, 'z')
}

/** `inner`'s box lies horizontally within `outer`'s (half a pixel of sub-pixel slack). */
async function expectInside(inner: Locator, outer: Locator, what: string): Promise<void> {
  // Retried: the mobile drawer slides in, and a box read mid-slide is not where it settles.
  await expect(async () => {
    const a = await inner.boundingBox()
    const b = await outer.boundingBox()
    expect(a, `${what} is laid out`).not.toBeNull()
    expect(b, `the container of ${what} is laid out`).not.toBeNull()
    expect(a!.x, `${what} starts inside its container`).toBeGreaterThanOrEqual(b!.x - 0.5)
    expect(a!.x + a!.width, `${what} ends inside its container`).toBeLessThanOrEqual(b!.x + b!.width + 0.5)
  }).toPass({ timeout: 5000 })
}

/** `before` ends where `after` starts or earlier: the two do not overlap (half a pixel of slack). */
async function expectLeftOf(before: Locator, after: Locator, what: string): Promise<void> {
  await expect(async () => {
    const a = await before.boundingBox()
    const b = await after.boundingBox()
    expect(a, `${what} is laid out`).not.toBeNull()
    expect(b, `what follows ${what} is laid out`).not.toBeNull()
    expect(a!.x + a!.width, `${what} ends before what follows it starts`).toBeLessThanOrEqual(b!.x + 0.5)
  }).toPass({ timeout: 5000 })
}

/** The element is shown, and either whole or with at least 48 px (about seven letters) of it. */
async function expectReadable(el: Locator, what: string): Promise<void> {
  await expect(el).toBeVisible()
  const { shown, full } = await el.evaluate((e) => ({ shown: e.clientWidth, full: e.scrollWidth }))
  expect(shown, `${what} keeps room to be read`).toBeGreaterThanOrEqual(Math.min(full, 48))
}

/** The element is visible but cut short — it is the part of the row that gave way. */
async function expectShortened(el: Locator, what: string): Promise<void> {
  await expect(el).toBeVisible()
  const { shown, full, ellipsis } = await el.evaluate((e) => ({
    shown: e.clientWidth,
    full: e.scrollWidth,
    ellipsis: getComputedStyle(e).textOverflow,
  }))
  expect(shown, `${what} still shows something`).toBeGreaterThan(0)
  expect(full, `${what} is shortened`).toBeGreaterThan(shown)
  expect(ellipsis, `${what} ends in an ellipsis`).toBe('ellipsis')
}
