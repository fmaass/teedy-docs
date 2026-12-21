import { test, expect, type Locator, type Page } from './fixtures'
import { measureContrast, measureIconContrast, MINIMUM_RATIO, type TextContrast } from './contrast'
import { deleteDocApi, gotoDocumentList, gotoRouteReady, isMobileViewport, ROUTE_ROOT, unique } from './helpers'

// Legibility of the components whose dark styles did not reach them: the search help and the
// description editor. Quill's stylesheet sets its own colours state by state, so each state of the
// editor can lose its override alone and is measured on its own.

const textsOf = (measured: TextContrast[]) => measured.map(({ text }) => text)

function expectLegible(state: string, measured: TextContrast[]) {
  const tooFaint = measured.filter(({ ratio }) => ratio < MINIMUM_RATIO).map((m) => `${m.ratio} ${m.element} ${m.text}`)
  expect.soft([...new Set(tooFaint)], state).toEqual([])
}

/** Measures the words and the icons below `root`; `words` are the texts that have to be among them. */
async function checkState(state: string, root: Locator, words: string[]) {
  const texts = await measureContrast(root)
  expect(textsOf(texts), state).toEqual(expect.arrayContaining(words))
  expectLegible(state, [...texts, ...(await measureIconContrast(root))])
}

// Set on the device only: the header button would also save it to the admin account that every other
// spec shares.
async function useDarkTheme(page: Page) {
  await page.addInitScript(() => localStorage.setItem('teedy-dark-mode', 'true'))
}

test('the contrast check measures known pairs', async ({ page }) => {
  await gotoDocumentList(page)
  await page.evaluate(() => {
    const sample = document.createElement('div')
    sample.id = 'contrast-sample'
    sample.innerHTML = `
      <p style="background:#2aabd2;color:#fff">brand</p>
      <p style="background:#fff;color:#000">black</p>
      <div style="background:#fff"><p style="color:#000;opacity:0.5">faded</p></div>
      <div style="background:#000"><p style="background:rgb(255 255 255 / 50%);color:#000">tinted</p></div>
      <style>#contrast-sample .generated::before { content: 'generated'; color: #444; }</style>
      <p class="generated" style="background:#09090b;color:#fff"></p>
      <svg width="18" height="18" style="background:#fff">
        <g stroke="#eee"><line stroke="#2aabd2" x1="2" x2="16" y1="9" y2="9" /></g>
        <rect fill="#000" width="4" height="4" />
        <rect fill="none" width="4" height="4" />
        <defs><rect id="unused" fill="#fff" width="4" height="4" /></defs>
      </svg>
      <input style="background:#fff;color:#000" value="filled">
      <button disabled style="background:#fff;color:#eee">disabled</button>`
    document.body.append(sample)
  })
  const sample = page.locator('#contrast-sample')
  const ratios = Object.fromEntries((await measureContrast(sample)).map(({ text, ratio }) => [text, ratio]))
  expect(ratios).toEqual({
    brand: 2.67,
    black: 21,
    faded: expect.closeTo(3.95, 1),
    tinted: expect.closeTo(5.28, 1),
    filled: 21,
    generated: 2.04,
  })
  const icons = await measureIconContrast(sample)
  expect(icons.map(({ element, text, ratio }) => `${element} ${text} ${ratio}`)).toEqual([
    'line stroke 2.67',
    'rect fill 21',
  ])
})

test('the code samples of the search help stand out in the dark theme', async ({ page }) => {
  await useDarkTheme(page)
  await gotoDocumentList(page)
  await expect(page.locator('html')).toHaveClass(/dark-mode/)
  // The default-password banner slides in above the search bar as the page opens, which moves
  // the help button. A click while it moves is retried, and the retry scrolls the button into view
  // again; the popover binds its scroll listener as it opens, receives that scroll a frame later and
  // closes. Clicking once the banner has fully appeared leaves nothing to scroll. The server decides
  // whether the banner shows at all: an instance started with its own admin password has none.
  const user = await page.request.get('/api/user')
  expect(user.ok(), 'read the signed-in user').toBeTruthy()
  if (((await user.json()) as { is_default_password?: boolean }).is_default_password) {
    await expect(page.locator('.default-password-banner')).toHaveCSS('opacity', '1')
  }
  await page.getByRole('button', { name: 'Search help' }).click()
  const help = page.locator('.search-help')
  await expect(help).toContainText('tag:invoice')
  await expect(help).toContainText('mime:application/pdf')
  await checkState('search help', help, ['tag:invoice', 'mime:application/pdf'])
})

test.describe('the description editor in the dark theme', () => {
  test.beforeEach(async ({ page, cleanup }) => {
    test.skip(isMobileViewport(page), 'hover and focus states need a mouse')

    const res = await page.request.put('/api/document', {
      form: {
        title: unique('dark-editor'),
        language: 'eng',
        description:
          '<h2>Contract</h2><p>Valid until <strong>December</strong>, see <a href="https://example.com">the terms</a>.</p><ul><li>First</li><li>Second</li></ul><blockquote>Quoted</blockquote>',
      },
    })
    expect(res.ok(), 'create the document').toBeTruthy()
    const { id } = (await res.json()) as { id: string }
    cleanup.defer('purge the document', () => deleteDocApi(page.request, id))

    await useDarkTheme(page)
    await gotoRouteReady(page, `/#/document/edit/${id}`, ROUTE_ROOT.documentEdit)
    await expect(page.locator('html')).toHaveClass(/dark-mode/)
    // The stylesheet arrives with the editor, which loads on its own after the form.
    await expect(editorOf(page).content).toContainText('Quoted')
  })

  function editorOf(page: Page) {
    const root = page.locator('#edit-desc')
    return {
      toolbar: root.locator('.ql-toolbar'),
      label: root.locator('.ql-picker-label'),
      options: root.locator('.ql-picker-options'),
      content: root.locator('.ql-editor'),
      tooltip: root.locator('.ql-tooltip'),
    }
  }

  test('its icons, format picker, text and links stand out', async ({ page }) => {
    const { toolbar, content } = editorOf(page)
    expect(new Set(textsOf(await measureIconContrast(toolbar))), 'both kinds of paint').toEqual(
      new Set(['stroke', 'fill']),
    )
    await checkState('toolbar', toolbar, ['Normal'])
    await checkState('description', content, ['Quoted', 'the terms'])
  })

  test('its format picker stands out when hovered and open', async ({ page }) => {
    const { label, options } = editorOf(page)
    await label.hover()
    await checkState('label, hovered', label, ['Normal'])
    await label.click()
    await expect(options).toBeVisible()
    await page.mouse.move(0, 0)
    await checkState('label, open', label, ['Normal'])
  })

  test('its format picker stands out on a chosen heading', async ({ page }) => {
    const { label, options, content } = editorOf(page)
    await content.getByText('Contract').click()
    await expect(label).toHaveClass(/ql-active/)
    await checkState('label of a chosen heading', label, ['Heading 2'])

    // Opened with the keyboard: a click on the label moves the focus out of the text, and Quill then
    // marks no option as the current one.
    await label.press('Enter')
    await expect(options).toBeVisible()
    await expect(label).toHaveClass(/ql-active/)
    await checkState('label of a chosen heading, open', label, ['Heading 2'])
    await checkState('chosen option', options.locator('.ql-selected'), ['Heading 2'])
    await checkState('options', options, ['Heading 1', 'Heading 3', 'Normal'])
    for (const name of ['Heading 1', 'Heading 2']) {
      const option = options.locator(`[data-value="${name.slice(-1)}"]`)
      await option.hover()
      await checkState(`option ${name}, hovered`, option, [name])
    }
  })

  test('its buttons stand out when hovered, focused and pressed', async ({ page }) => {
    const { toolbar, content } = editorOf(page)
    const strike = toolbar.locator('.ql-strike')
    await strike.hover()
    await checkState('button, hovered', strike, [])
    await page.mouse.move(0, 0)
    await strike.focus()
    await checkState('button, focused', strike, [])
    await content.getByText('December').click()
    const bold = toolbar.locator('.ql-bold')
    await expect(bold).toHaveClass(/ql-active/)
    await checkState('button, pressed', bold, [])
  })

  test('its link popup stands out while showing and editing', async ({ page }) => {
    const { content, tooltip } = editorOf(page)
    await content.getByText('the terms').click()
    await expect(tooltip).toBeVisible()
    await checkState('popup', tooltip, ['Visit URL:', 'https://example.com', 'Edit', 'Remove'])
    await tooltip.locator('.ql-action').click()
    await checkState('popup, editing', tooltip, ['Enter link:', 'https://example.com', 'Save'])
    await tooltip.locator('input').fill('')
    await checkState('popup, no address', tooltip.locator('input'), ['https://quilljs.com'])
  })
})
