import { expect, test as base, type Locator, type Page } from '@playwright/test'
import type { GalleryEntry } from '../../src/dev/component-gallery/types'
import { missingId, refusedDocumentId } from '../../src/dev/component-gallery/fixtures'
import { gotoRouteReady } from '../helpers'
import {
  judgeContrast,
  measureContrast,
  measureIconContrast,
  MINIMUM_RATIO,
  notMeasured,
  type TextContrast,
} from './contrast'

// Checks of the development-only component gallery (npm run test:gallery). The examples come from the
// gallery's own registry, so a new example is covered by the first two groups without a change here.

const GALLERY = '/#/__component-gallery'
const THEMES = ['light', 'dark'] as const
// The theme family of the new shell, and the one it replaces there unless a user has chosen it. The width
// of the focus ring tells them apart.
const NEW_SHELL_FAMILIES = [
  { family: 'Aura', chosen: null, focusRing: '1px' },
  { family: 'Lara', chosen: 'Lara', focusRing: '0' },
]

// The two answers that are meant to fail, for the states "server refuses the change" and "uploaded
// icon that is gone". Anything else is a problem, a 501 for a call without a fixture included.
const REFUSED_ON_PURPOSE = [
  `500 PUT /api/favorite/${refusedDocumentId}`,
  `404 GET /api/tag/icon/${missingId}/data`,
]

interface Options {
  theme: (typeof THEMES)[number]
  /** What the browser has stored before the app starts. */
  stored: Record<string, string>
}

const test = base.extend<Options & { gallery: Page }>({
  theme: ['light', { option: true }],
  stored: [{}, { option: true }],
  // The opened gallery. A test also fails for anything that went wrong on the page meanwhile.
  gallery: async ({ page, baseURL, theme, stored }, use) => {
    const problems: string[] = []
    page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`))
    page.on('console', (message) => {
      // Vue's development build logs an error thrown in a component instead of rethrowing it.
      if (!['error', 'warning'].includes(message.type())) return
      // Reported by the response handler below, which knows the address.
      if (message.text().startsWith('Failed to load resource')) return
      problems.push(`console: ${message.text()}`)
    })
    page.on('request', (request) => {
      const url = request.url()
      if (!url.startsWith(baseURL!) && !/^(data|blob):/.test(url)) problems.push(`left the gallery: ${url}`)
    })
    page.on('response', (response) => {
      if (response.status() < 400) return
      const answer = `${response.status()} ${response.request().method()} ${response.url().replace(baseURL!, '')}`
      if (!REFUSED_ON_PURPOSE.includes(answer)) problems.push(answer)
    })
    await page.addInitScript(
      (settings) => Object.entries(settings).forEach(([key, value]) => localStorage.setItem(key, value)),
      { 'teedy-dark-mode': String(theme === 'dark'), ...stored },
    )
    await gotoRouteReady(page, GALLERY, '.component-gallery')
    await use(page)
    expect(problems, 'errors, warnings and unexpected requests').toEqual([])
  },
})

/** What the checks need of the registry, read from the module the page itself has loaded. */
function readRegistry(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/dev/component-gallery/registry.ts'
    const { registry } = (await import(path)) as { registry: GalleryEntry[] }
    return registry.flatMap((entry) =>
      'leftOut' in entry
        ? []
        : [
            {
              name: entry.name,
              states: entry.states.map((state) => ({
                example: `${entry.name} / ${state.name}`,
                rendersNothing: !!state.rendersNothing,
                opens: !!state.rendersNothing && !!state.trigger,
              })),
              oldShellExceptions: entry.oldShellExceptions ?? [],
            },
          ],
    )
  })
}

function example(page: Page, name: string) {
  const root = page.locator(`[data-example="${name}"]`)
  return {
    stage: root.locator('.gallery-stage'),
    event: root.locator('.gallery-event'),
    trigger: root.locator('.gallery-trigger'),
  }
}

interface Overlay {
  example: string
  open: (parts: ReturnType<typeof example>) => Promise<void>
  panel: string
  /** For a panel without text: how many placeholders it shows instead. */
  skeletons?: number
  /** For an overlay the Escape key does not close. */
  close?: (panel: Locator) => Promise<void>
}

const openTrigger: Overlay['open'] = ({ trigger }) => trigger.click()
const keepBoth: Overlay['close'] = (panel) => panel.getByRole('button', { name: 'Keep both' }).click()
const openPicker: Overlay['open'] = ({ stage }) => stage.locator('.p-multiselect-dropdown').click()
const OVERLAYS: Overlay[] = [
  { example: 'FileConflictDialog / one conflict', open: openTrigger, panel: '.p-dialog', close: keepBoth },
  { example: 'FileConflictDialog / several conflicts', open: openTrigger, panel: '.p-dialog', close: keepBoth },
  { example: 'DocumentSlideOver / editable document', open: openTrigger, panel: '.p-drawer' },
  { example: 'DocumentSlideOver / read-only document without files', open: openTrigger, panel: '.p-drawer' },
  { example: 'DocumentSlideOver / loading', open: openTrigger, panel: '.p-drawer', skeletons: 3 },
  { example: 'TagQuickMenu / some tags assigned', open: openTrigger, panel: '.tag-quick-menu' },
  { example: 'TagQuickMenu / every tag assigned', open: openTrigger, panel: '.tag-quick-menu' },
  {
    example: 'TagOverflow / two more tags',
    open: ({ stage }) => stage.locator('.tag-overflow').click(),
    panel: '.p-popover',
  },
  {
    example: 'DocumentSearchBar / empty',
    open: ({ stage }) => stage.getByRole('button').click(),
    panel: '.p-popover',
  },
  {
    example: 'BulkActionBar / documents selected',
    open: ({ stage }) => stage.getByRole('button', { name: 'Set language' }).click(),
    panel: '.p-popover',
  },
  {
    example: 'FileListTable / read-only',
    open: ({ stage }) => stage.locator('.file-columns-btn').click(),
    panel: '.p-popover',
  },
  { example: 'TagPicker / nothing selected', open: openPicker, panel: '.p-multiselect-overlay' },
  { example: 'TagPicker / tags selected', open: openPicker, panel: '.p-multiselect-overlay' },
  { example: 'TagPicker / limited to one tag', open: openPicker, panel: '.p-multiselect-overlay' },
  {
    example: 'TagPicker / offering to create a tag',
    open: async (parts) => {
      await openPicker(parts)
      await parts.stage.page().getByRole('searchbox').fill('Garden')
    },
    panel: '.p-multiselect-overlay:has(.tp-create-row)',
  },
  {
    example: 'TagForm / creating, flat',
    open: ({ stage }) => stage.locator('.p-select-dropdown').first().click(),
    panel: '.p-select-overlay',
  },
  {
    example: 'AclEditor / editable, with a fixed owner',
    open: ({ stage }) => stage.getByRole('combobox').first().pressSequentially('an'),
    panel: '.p-autocomplete-overlay',
  },
]

async function openOverlay(page: Page, overlay: Overlay) {
  const panel = page.locator(overlay.panel)
  await overlay.open(example(page, overlay.example))
  await expect(panel, overlay.example).toBeVisible()
  return {
    panel,
    close: async () => {
      if (overlay.close) await overlay.close(panel)
      else await page.keyboard.press('Escape')
      await expect(panel, `${overlay.example}, closed`).toHaveCount(0)
    },
  }
}

/** The contrast of every text on the page and, one after the other, in every overlay. */
async function measureEverything(gallery: Page, selectors: string[]): Promise<TextContrast[]> {
  // Data that arrives from the fixtures after the first paint.
  await gallery.waitForLoadState('networkidle')
  const texts = await measureContrast(gallery.locator('.component-gallery'), selectors)
  for (const overlay of OVERLAYS) {
    const { panel, close } = await openOverlay(gallery, overlay)
    const inPanel = await measureContrast(panel, selectors)
    if (overlay.skeletons) {
      const skeletons = panel.locator('.p-skeleton')
      await expect(skeletons, overlay.example).toHaveCount(overlay.skeletons)
      for (const skeleton of await skeletons.all()) await expect(skeleton, overlay.example).toBeVisible()
    } else {
      expect(inPanel.length, `text in the overlay of ${overlay.example}`).toBeGreaterThan(0)
    }
    texts.push(...inPanel.map((text) => ({ ...text, example: overlay.example })))
    await close()
  }
  return texts
}

for (const theme of THEMES) {
  test.describe(`${theme} theme`, () => {
    test.use({ theme })

    test('every example renders', async ({ gallery }) => {
      const states = (await readRegistry(gallery)).flatMap((entry) => entry.states)
      const shown = await gallery
        .locator('[data-example]')
        .evaluateAll((all) => all.map((element) => (element as HTMLElement).dataset.example))
      expect(shown).toEqual(states.map((state) => state.example))

      for (const { example: name, rendersNothing } of states) {
        // Something with a size, rather than any element: an empty wrapper is not a rendered example.
        const drawn = () =>
          example(gallery, name).stage.evaluate((stage) =>
            Array.from(stage.querySelectorAll('*')).some((element) => {
              const { width, height } = element.getBoundingClientRect()
              return width > 1 && height > 1
            }),
          )
        await expect.poll(drawn, { message: name }).toBe(!rendersNothing)
      }

      const background = await gallery.evaluate(() => getComputedStyle(document.body).backgroundColor)
      const brightness = Math.max(...background.match(/\d+/g)!.slice(0, 3).map(Number))
      expect(brightness > 127, `page background ${background}`).toBe(theme === 'light')
    })

    test('overlays open, and text contrast is at least 4.5:1 but for the listed old text', async ({ gallery }) => {
      test.slow()
      const entries = await readRegistry(gallery)
      const opening = entries.flatMap((entry) => entry.states).filter((state) => state.opens)
      const opened = OVERLAYS.map((overlay) => overlay.example)
      expect(opening.map((state) => state.example).filter((name) => !opened.includes(name)), 'never opened').toEqual([])

      const accepted = entries.flatMap((entry) =>
        entry.oldShellExceptions
          .filter((exception) => exception.theme === theme)
          .flatMap(({ states, selector, measured }) =>
            states.map((state) => ({ example: `${entry.name} / ${state}`, selector, measured })),
          ),
      )
      const selectors = [...new Set(accepted.map(({ selector }) => selector))]

      const texts = await measureEverything(gallery, selectors)
      expect(judgeContrast(texts, accepted)).toEqual([])
    })
  })

  for (const { family, chosen, focusRing } of NEW_SHELL_FAMILIES) {
    test.describe(`new shell, ${family}, ${theme} theme`, () => {
      test.use({ theme, stored: { 'teedy-shell': 'new', ...(chosen && { 'teedy-theme': chosen }) } })

      test.beforeEach(async ({ gallery }) => {
        const html = gallery.locator('html')
        await expect(html).toHaveClass(/(^| )new-shell( |$)/)
        await expect(html).toHaveClass(theme === 'dark' ? /dark-mode/ : /^(?!.*dark-mode)/)
        const ring = () => html.evaluate((el) => getComputedStyle(el).getPropertyValue('--p-focus-ring-width').trim())
        await expect.poll(ring, { message: `the theme family is ${family}` }).toBe(focusRing)
      })

      test('every text has a contrast of at least 4.5:1', async ({ gallery }) => {
        test.slow()
        const listed = (await readRegistry(gallery)).flatMap((entry) =>
          entry.oldShellExceptions.flatMap(({ states, selector }) =>
            states.map((state) => ({ example: `${entry.name} / ${state}`, selector })),
          ),
        )
        listed.push({ example: 'ShellNavLink / current page', selector: '.panel-link.active .panel-link-label' })
        const texts = await measureEverything(gallery, [...new Set(listed.map(({ selector }) => selector))])
        expect(notMeasured(texts, listed)).toEqual([])
        expect(judgeContrast(texts, [])).toEqual([])
      })

      test('red buttons and the rows of the tag tree are readable when hovered and pressed', async ({ gallery }) => {
        const check = async (name: string, target: Locator) => {
          const texts = await measureContrast(target)
          expect(texts.length, name).toBeGreaterThan(0)
          expect.soft(judgeContrast(texts, []), name).toEqual([])
        }
        const hoverAndPress = async (name: string, button: Locator) => {
          await button.hover()
          await check(`${name}, hovered`, button)
          await gallery.mouse.down()
          await check(`${name}, pressed`, button)
          await gallery.mouse.up()
        }
        const bulk = example(gallery, 'BulkActionBar / documents selected').stage
        await hoverAndPress('a filled button', bulk.locator('.p-button-danger'))

        const rows = example(gallery, 'TagTreePanel / filtering, with an excluded tag').stage.locator('.tag-tree-node')
        for (const row of await rows.all()) {
          await row.hover()
          await check('a row', row)
          await expect(row).toHaveCSS('opacity', '1')
        }
        // Neither state is told by its colour alone.
        const excluded = rows.and(gallery.locator('.tag-excluded'))
        await expect(excluded.locator('.state-icon.exclude')).toBeVisible()
        await expect(excluded).toHaveCSS('text-decoration-line', 'line-through')
        await expect(rows.and(gallery.locator('.tag-dimmed')).locator('.tag-dot')).toHaveCSS('mask-image', /gradient/)

        await openTrigger(example(gallery, 'DocumentSlideOver / editable document'))
        await hoverAndPress('a button without a fill', gallery.locator('.slide-delete-btn'))
      })
    })
  }
}

test('the contrast check measures known pairs', async ({ gallery }) => {
  await gallery.evaluate(() => {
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
  const ratios = Object.fromEntries(
    (await measureContrast(gallery.locator('#contrast-sample'))).map(({ text, ratio }) => [text, ratio]),
  )
  expect(ratios).toEqual({
    brand: 2.67,
    black: 21,
    faded: expect.closeTo(3.95, 1),
    tinted: expect.closeTo(5.28, 1),
    filled: 21,
    generated: 2.04,
  })
  const icons = await measureIconContrast(gallery.locator('#contrast-sample'))
  expect(icons.map(({ element, text, ratio }) => `${element} ${text} ${ratio}`)).toEqual([
    'line stroke 2.67',
    'rect fill 21',
  ])
})

test('a call without a fixture is refused', async ({ request }) => {
  expect((await request.get('/api/document/list')).status()).toBe(501)
})

test('the design tokens are shown with a value', async ({ gallery }) => {
  const tokens = gallery.locator('.gallery-tokens [data-token]')
  await expect(tokens.filter({ hasText: '--teedy-font-size-md: 0.875rem' })).toBeVisible()
  await expect(tokens.filter({ hasText: '--teedy-danger-bg / -text' })).toBeVisible()
  expect(await tokens.count()).toBeGreaterThan(30)
})

test('the theme button switches the whole page', async ({ gallery }) => {
  const background = () => gallery.evaluate(() => getComputedStyle(document.body).backgroundColor)
  const light = await background()
  await gallery.locator('.gallery-theme').click()
  await expect.poll(background).not.toBe(light)
})

test('a link out of an example is named and not followed', async ({ gallery }) => {
  const { stage } = example(gallery, 'DocumentGallery / documents')
  await stage.getByRole('button', { name: /Invoices/ }).first().click()
  await expect(gallery.locator('.gallery-blocked-link')).toContainText('/document?tags=')
  expect(new URL(gallery.url()).hash).toBe('#/__component-gallery')
})

test('buttons report their event, and disabled ones cannot be used', async ({ gallery }) => {
  const error = example(gallery, 'ErrorState / default text')
  await error.stage.getByRole('button', { name: 'Retry' }).click()
  await expect(error.event).toHaveText('retry()')

  const empty = example(gallery, 'EmptyState / own icon and action')
  await empty.stage.getByRole('button', { name: 'Add a tag' }).click()
  await expect(empty.event).toHaveText('action()')

  const badge = example(gallery, 'TagBadge / removable, emoji icon')
  await badge.stage.getByRole('button').click()
  await expect(badge.event).toHaveText('remove()')

  await expect(example(gallery, 'CameraCaptureButton / enabled').stage.getByRole('button').first()).toBeEnabled()
  await expect(example(gallery, 'CameraCaptureButton / disabled').stage.getByRole('button').first()).toBeDisabled()
  const bulkButtons = example(gallery, 'BulkActionBar / applying a change').stage.getByRole('button')
  await expect(bulkButtons).toHaveCount(7)
  for (const button of await bulkButtons.all()) await expect(button).toBeDisabled()
})

test('a favourite is kept, and taken back when the server refuses it', async ({ gallery }) => {
  const star = (state: string) => example(gallery, `FavoriteStar / ${state}`).stage.getByRole('button')
  await expect(star('favourite, large')).toHaveAttribute('aria-pressed', 'true')
  await star('not a favourite').click()
  await expect(star('not a favourite')).toHaveAttribute('aria-pressed', 'true')

  await star('server refuses the change').click()
  await expect(gallery.locator('.p-toast-message-error')).toBeVisible()
  await expect(star('server refuses the change')).toHaveAttribute('aria-pressed', 'false')
})

test('switches for shared state reach the examples', async ({ gallery }) => {
  const banner = example(gallery, 'DefaultPasswordBanner / default password in use')
  await expect(banner.stage.locator('.default-password-banner')).toBeVisible()
  await banner.trigger.click()
  await expect(banner.stage.locator('.default-password-banner')).toHaveCount(0)

  const mark = example(gallery, 'TagIconMark / emoji')
  await expect(mark.stage.locator('.tag-icon')).toBeVisible()
  await mark.trigger.click()
  await expect(mark.stage.locator('.tag-icon')).toHaveCount(0)

  const synonyms = example(gallery, 'TagTreePanel / tree').stage.locator('.tag-synonyms')
  await expect(synonyms).toHaveCount(2)
  await example(gallery, 'SynonymToggle / follows the stored setting').stage.getByRole('switch').click()
  await expect(synonyms).toHaveCount(0)
})

test('the conflict dialog stays until it is answered', async ({ gallery }) => {
  const dialog = gallery.getByRole('dialog')
  await example(gallery, 'FileConflictDialog / one conflict').trigger.click()
  await expect(dialog).toContainText('policy.pdf')
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await gallery.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Keep both' }).click()
  await expect(dialog).toHaveCount(0)

  await example(gallery, 'FileConflictDialog / several conflicts').trigger.click()
  await expect(dialog.getByRole('checkbox')).not.toBeChecked()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toHaveCount(0)
})

test('the document panel offers deletion only for an editable document', async ({ gallery }) => {
  const panel = gallery.locator('.p-drawer')
  await example(gallery, 'DocumentSlideOver / editable document').trigger.click()
  await expect(panel.getByRole('button', { name: 'Delete' })).toBeVisible()
  await panel.getByRole('tab', { name: /Files/ }).click()
  await expect(panel.getByText('photo.png')).toBeVisible()
  await gallery.keyboard.press('Escape')
  await expect(panel).toHaveCount(0)

  await example(gallery, 'DocumentSlideOver / read-only document without files').trigger.click()
  await expect(panel.getByRole('button', { name: 'Open' })).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Delete' })).toHaveCount(0)
})

test('the hidden tags open and close from the keyboard', async ({ gallery }) => {
  const more = example(gallery, 'TagOverflow / two more tags').stage.locator('.tag-overflow')
  await expect(more).toHaveAccessibleName(/2/)
  await more.press('Enter')
  await expect(more).toHaveAttribute('aria-expanded', 'true')
  await expect(gallery.locator('.tag-overflow-panel').getByText('Contracts')).toBeVisible()
  await gallery.keyboard.press('Escape')
  await expect(more).toHaveAttribute('aria-expanded', 'false')
})

test('the tag picker filters, selects, stops at its limit and offers to create', async ({ gallery }) => {
  const overlay = gallery.locator('.p-multiselect-overlay')
  const openPicker = (state: string) =>
    example(gallery, `TagPicker / ${state}`).stage.locator('.p-multiselect-dropdown').click()

  await openPicker('nothing selected')
  await overlay.getByRole('searchbox').fill('nothing has this name')
  await expect(overlay.getByRole('option', { name: 'Car' })).toHaveCount(0)
  await overlay.getByRole('searchbox').fill('car')
  // The list is placed anew when its length changes, and a click at that moment can be lost.
  const car = overlay.getByRole('option', { name: 'Car' })
  await expect(async () => {
    if ((await car.getAttribute('aria-selected')) !== 'true') await car.click()
    await expect(car).toHaveAttribute('aria-selected', 'true', { timeout: 1000 })
  }).toPass({ timeout: 15_000 })
  await gallery.keyboard.press('Escape')
  await expect(overlay).toHaveCount(0)
  await expect(example(gallery, 'TagPicker / nothing selected').stage.locator('.teedy-tag')).toHaveText('Car')

  await openPicker('limited to one tag')
  await expect(overlay.getByRole('option', { name: 'Taxes 2026' })).toHaveAttribute('aria-disabled', 'true')
  await gallery.keyboard.press('Escape')
  await expect(overlay).toHaveCount(0)

  await openPicker('offering to create a tag')
  await overlay.getByRole('searchbox').fill('Garden')
  await overlay.getByRole('button', { name: 'Create "Garden"' }).click()
  await expect(example(gallery, 'TagPicker / offering to create a tag').event).toHaveText('create(Garden)')
})

test('the quick menu adds a tag', async ({ gallery }) => {
  const menu = example(gallery, 'TagQuickMenu / some tags assigned')
  await menu.trigger.click()
  await gallery.locator('.tag-quick-menu .tqm-option').filter({ hasText: 'Health' }).click()
  await expect(menu.event).toContainText('addTag(')
})

test('permissions for something unsaved are collected', async ({ gallery }) => {
  const { stage } = example(gallery, 'AclEditor / collecting grants for something not saved yet')
  await expect(stage.getByRole('button', { name: 'Add' })).toBeDisabled()
  await stage.getByRole('combobox').first().pressSequentially('an')
  await gallery.getByRole('option', { name: 'anna' }).click()
  await stage.getByRole('button', { name: 'Add' }).click()
  await expect(stage.locator('.acl-row')).toContainText('anna')
  await stage.locator('.acl-row').getByRole('button').click()
  await expect(stage.locator('.acl-row')).toHaveCount(0)
})

test('the tag form names an unusable colour and emoji', async ({ gallery }) => {
  const form = example(gallery, 'TagForm / creating, flat').stage
  await form.locator('#gallery-create-color-hex').fill('zzz')
  await expect(form.getByRole('alert')).toBeVisible()

  const icon = example(gallery, 'TagIconField / emoji').stage
  await icon.getByRole('textbox').fill('word')
  await expect(icon.getByRole('alert')).toBeVisible()
})

test('workflow steps are added and moved within their bounds', async ({ gallery }) => {
  const steps = example(gallery, 'WorkflowStepEditor / validate, then approve').stage.locator('.step-card')
  const button = (step: number, name: string) => steps.nth(step).getByRole('button', { name })
  await expect(button(0, 'Move up')).toBeDisabled()
  await expect(button(1, 'Move down')).toBeDisabled()
  await button(1, 'Move up').click()
  await expect(steps.first().locator('.step-name')).toHaveValue('Approve the payment')

  const empty = example(gallery, 'WorkflowStepEditor / no steps').stage
  await expect(empty.locator('.step-card')).toHaveCount(0)
  await empty.getByRole('button').click()
  await expect(empty.locator('.step-card')).toHaveCount(1)
})

test('tables sort, filter and report the opened row', async ({ gallery }) => {
  const table = example(gallery, 'DocumentTable / single selection, sorted')
  await expect(table.stage.getByRole('columnheader', { name: 'Title' })).toHaveAttribute('aria-sort', 'ascending')
  await table.stage.getByRole('link', { name: 'Note' }).click()
  await expect(table.event).toContainText('-note)')

  const fileTable = example(gallery, 'FileListTable / read-only').stage
  await expect(fileTable.getByText('photo.png')).toBeVisible()
  await fileTable.locator('.file-filter-input').fill('policy')
  await expect(fileTable.getByText('photo.png')).toHaveCount(0)
})

test('the description editor takes text', async ({ gallery }) => {
  const editor = example(gallery, 'RichDescriptionEditor / empty')
  await editor.stage.locator('.ql-editor').pressSequentially('Hello')
  await expect(editor.event).toHaveText('update:modelValue(<p>Hello</p>)')
})

test.describe('the description editor in the dark theme', () => {
  test.use({ theme: 'dark' })

  // Quill's stylesheet sets its own colours state by state, so each state can lose its override alone.
  const expectLegible = (state: string, measured: TextContrast[]) => {
    const tooFaint = measured.filter(({ ratio }) => ratio < MINIMUM_RATIO).map((m) => `${m.ratio} ${m.element} ${m.text}`)
    expect.soft([...new Set(tooFaint)], state).toEqual([])
  }
  const textsOf = (measured: TextContrast[]) => measured.map(({ text }) => text)

  /** Measures the words and the icons below `root`; `words` are the texts that have to be among them. */
  async function checkState(state: string, root: Locator, words: string[]) {
    const texts = await measureContrast(root)
    expect(textsOf(texts), state).toEqual(expect.arrayContaining(words))
    expectLegible(state, [...texts, ...(await measureIconContrast(root))])
  }

  function editorOf(gallery: Page, state: string) {
    const { stage } = example(gallery, `RichDescriptionEditor / ${state}`)
    return {
      toolbar: stage.locator('.ql-toolbar'),
      label: stage.locator('.ql-picker-label'),
      options: stage.locator('.ql-picker-options'),
      content: stage.locator('.ql-editor'),
      tooltip: stage.locator('.ql-tooltip'),
    }
  }

  test.beforeEach(({ gallery }) => gallery.waitForLoadState('networkidle'))

  test('its icons, format picker, text and links stand out', async ({ gallery }) => {
    const { toolbar, content } = editorOf(gallery, 'formatted text')
    expect(new Set(textsOf(await measureIconContrast(toolbar))), 'both kinds of paint').toEqual(
      new Set(['stroke', 'fill']),
    )
    await checkState('toolbar', toolbar, ['Normal'])
    await checkState('description', content, ['Quoted', 'the terms'])
  })

  test('its format picker stands out in every state', async ({ gallery }) => {
    const plain = editorOf(gallery, 'empty')
    await plain.label.hover()
    await checkState('label, hovered', plain.label, ['Normal'])
    await plain.label.click()
    await expect(plain.options).toBeVisible()
    await gallery.mouse.move(0, 0)
    await checkState('label, open', plain.label, ['Normal'])

    const { label, options, content } = editorOf(gallery, 'formatted text')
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

  test('its buttons stand out when hovered, focused and pressed', async ({ gallery }) => {
    const { toolbar, content } = editorOf(gallery, 'formatted text')
    const strike = toolbar.locator('.ql-strike')
    await strike.hover()
    await checkState('button, hovered', strike, [])
    await gallery.mouse.move(0, 0)
    await strike.focus()
    await checkState('button, focused', strike, [])
    await content.getByText('December').click()
    const bold = toolbar.locator('.ql-bold')
    await expect(bold).toHaveClass(/ql-active/)
    await checkState('button, pressed', bold, [])
  })

  test('its link popup stands out while showing and editing', async ({ gallery }) => {
    const { content, tooltip } = editorOf(gallery, 'formatted text')
    await content.getByText('the terms').click()
    await expect(tooltip).toBeVisible()
    await checkState('popup', tooltip, ['Visit URL:', 'https://example.com', 'Edit', 'Remove'])
    await tooltip.locator('.ql-action').click()
    await checkState('popup, editing', tooltip, ['Enter link:', 'https://example.com', 'Save'])
    await tooltip.locator('input').fill('')
    await checkState('popup, no address', tooltip.locator('input'), ['https://quilljs.com'])
  })
})
