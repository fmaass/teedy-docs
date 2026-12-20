import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'

// What the shell shows at each width, and what a change of the width leaves alone. The real shells on the
// real routes; only the HTTP client and the width of the window are replaced.
const responses = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../../api/client', () => {
  const answer = (url: string) =>
    responses.has(url) ? Promise.resolve({ data: responses.get(url) }) : new Promise(() => {})
  return { default: { get: answer, post: answer, put: answer, delete: answer } }
})

import { i18n } from '../../i18n'
import router from '../../router'
import { useAuthStore } from '../../stores/auth'
import { fakeViewport } from '../../testing/viewport'

vi.setConfig({ testTimeout: 20_000 })

const PANEL = 'aside.left-panel'
const RAIL = '.shell-rail'
const BAR = '.shell-bottom-bar'
const DRAWER = '.mobile-panel-drawer'
const ADD = 'a[href="#/document/add"]'
const SEARCH = '.top-bar input[type="search"]'
const MENU = '[data-control="menu"]'

let wrapper: VueWrapper
let viewport: ReturnType<typeof fakeViewport>

const one = <T extends HTMLElement>(selector: string, root: ParentNode = document): T => {
  const found = root.querySelectorAll<T>(selector)
  expect(found.length, selector).toBe(1)
  return found[0]
}
const shown = (selector: string) => document.querySelectorAll(selector).length
const named = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>('a, button'), (el) => [
    el.getAttribute('aria-label') ?? el.textContent!.trim(),
    el.getAttribute('href') ?? 'button',
  ])
const currentIn = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('[aria-current]'), (el) => [el.getAttribute('href'), el.getAttribute('aria-current')])

async function open(path: string, width: number, shell: 'old' | 'new' = 'new') {
  viewport = fakeViewport(width)
  localStorage.setItem('teedy-shell', shell)
  await router.push(path)
  wrapper = mount(
    { template: '<router-view />' },
    {
      attachTo: document.body,
      global: {
        stubs: { transition: false },
        plugins: [
          router,
          i18n,
          PrimeVue,
          ToastService,
          ConfirmationService,
          [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
        ],
      },
    },
  )
  await flushPromises()
  expect(wrapper.find('[data-shell]').attributes('data-shell')).toBe(shell)
}

async function resizeTo(width: number) {
  viewport.resizeTo(width)
  await flushPromises()
}

async function openDrawer(): Promise<HTMLElement> {
  const menu = one(MENU)
  menu.focus()
  menu.click()
  await flushPromises()
  const drawer = one(DRAWER)
  await vi.waitFor(() => expect(drawer.contains(document.activeElement)).toBe(true))
  return drawer
}

/** A question that some other part of the app asks; returns the control in it. */
function openForeignDialog(): HTMLElement {
  const dialog = document.body.appendChild(document.createElement('div'))
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  return dialog.appendChild(document.createElement('button'))
}

const drawerGone = () => vi.waitFor(() => expect(shown(DRAWER)).toBe(0))

beforeEach(() => {
  localStorage.clear()
  responses.clear()
  responses.set('/tag/list', {
    tags: [
      { id: 'tag-1', name: 'Invoices', color: '#3399cc', parent: null },
      { id: 'tag-2', name: 'Paid', color: '#33cc99', parent: 'tag-1' },
    ],
  })
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = { anonymous: false, username: 'admin', base_functions: ['ADMIN'] } as unknown as typeof auth.user
  auth.initialized = true
})

afterEach(() => {
  wrapper.unmount()
  disposePinia(getActivePinia()!)
  document.body.replaceChildren()
})

describe('the navigation at each width', () => {
  it.each([
    [1280, PANEL],
    [1024, PANEL],
    // Zoom and scaled displays give widths between two pixels.
    [1023.5, RAIL],
    [1023, RAIL],
    [800, RAIL],
    [640, RAIL],
    [639.5, BAR],
    [639, BAR],
    [393, BAR],
  ])('at %s px is the %s and nothing else', async (width, expected) => {
    await open('/settings', width)
    expect([PANEL, RAIL, BAR].filter((selector) => shown(selector) > 0)).toEqual([expected])
    expect(shown(DRAWER)).toBe(0)
    // However the width changes, there is one way to add and one field to search.
    expect(one(ADD).closest('.top-bar') === null, 'Add is in the bar at the bottom').toBe(expected === BAR)
    expect(one(ADD).getAttribute('aria-label')).toBe(en.ui.add_document)
    one(SEARCH)
  })

  it('the old shell keeps its own limit', async () => {
    await open('/settings', 1024, 'old')
    const hamburger = `button[aria-label="${en.ui.menu}"]`
    expect([shown(PANEL), shown(hamburger)]).toEqual([0, 1])
    await resizeTo(1025)
    expect([shown(PANEL), shown(hamburger)]).toEqual([1, 0])
    await resizeTo(393)
    expect([shown(PANEL), shown(hamburger), shown(RAIL), shown(BAR)]).toEqual([0, 1, 0, 0])
  })
})

describe('the rail', () => {
  // Written out on purpose, as for the panel: a destination that comes or goes has to be a decision.
  it('offers the main destinations by name, and the way to all the others', async () => {
    await open('/document', 800)
    expect(named(one(RAIL))).toEqual([
      [en.ui.nav.expand, 'button'],
      [en.ui.documents, '#/document'],
      [en.ui.manage_tags, '#/tag'],
      [en.ui.trash, '#/document/trash'],
      [en.ui.history.title, '#/history'],
      [en.ui.nav.settings, '#/settings'],
    ])
    expect(one(RAIL).getAttribute('aria-label') ?? one(`${RAIL} nav`).getAttribute('aria-label')).toBe(en.ui.nav.primary)
  })

  it.each([
    ['/document', [['#/document', 'page']]],
    ['/document/trash', [['#/document/trash', 'page']]],
    ['/tag/some-tag', [['#/tag', 'true']]],
    ['/settings/monitoring', [['#/settings', 'true']]],
    ['/settings-unknown', []],
  ])('marks where the user is on %s', async (path, expected) => {
    await open(path, 800)
    expect(currentIn(one(RAIL))).toEqual(expected)
  })
})

describe('the bar at the bottom', () => {
  it('offers Documents, Search, Add and More', async () => {
    await open('/document', 393)
    expect(named(one(BAR))).toEqual([
      [en.ui.documents, '#/document'],
      [en.ui.nav.search, 'button'],
      [en.ui.add_document, '#/document/add'],
      [en.ui.nav.more, 'button'],
    ])
    expect(currentIn(one(BAR))).toEqual([['#/document', 'page']])
  })

  it('is a row below the content and not on top of it', async () => {
    await open('/document', 393)
    expect(one(BAR).previousElementSibling).toBe(one('.app-body'))
    expect(one(BAR).parentElement).toBe(one('.app-shell'))
  })

  it('Search goes to the field at the top and selects what is in it', async () => {
    await open('/settings', 393)
    const field = one<HTMLInputElement>(SEARCH)
    field.value = 'unpaid'
    field.dispatchEvent(new Event('input'))
    one(`${BAR} [data-control="search"]`).click()
    expect(document.activeElement).toBe(field)
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, 6])
  })
})

it.each([800, 393])('the drawer at %s px and the branches of the tags in it can be told by name', async (width) => {
  await open('/document', width)
  const drawer = await openDrawer()
  expect(drawer.getAttribute('aria-label')).toBe(en.ui.nav.primary)
  const toggles = Array.from(drawer.querySelectorAll('.p-tree-node-toggle-button'))
  expect(toggles.map((toggle) => toggle.getAttribute('aria-label'))).toEqual([en.ui.tag_tree.toggle_branch])
})

it('what the bar shows of a name is part of the name that is read out, in every language', async () => {
  await open('/document', 393)
  const catalogs = import.meta.glob<{ ui: { add_document: string; nav: { add: string } } }>('../../locale/*.json', {
    eager: true,
    import: 'default',
  })
  expect(Object.keys(catalogs)).toHaveLength(12)
  for (const [file, { ui }] of Object.entries(catalogs)) {
    expect(ui.add_document.toLowerCase(), file).toContain(ui.nav.add.toLowerCase())
  }
})

it.each([
  ['rail', 800],
  ['bar', 393],
])('Documents in the %s gives the filter back that was set', async (_name, width) => {
  await open('/document?search=unpaid', width)
  await router.push('/settings')
  await flushPromises()
  expect(shown(`[data-control="documents"][href="#/document?search=unpaid"]`)).toBe(1)
})

describe('a change of the width', () => {
  it('keeps the screen, what was typed into it and the search', async () => {
    await open('/settings/account', 1280)
    const field = one<HTMLInputElement>('#account-current-pass')
    field.value = 'typed'
    field.dispatchEvent(new Event('input'))
    const search = one<HTMLInputElement>(SEARCH)
    search.value = 'draft'
    search.dispatchEvent(new Event('input'))
    field.focus()
    for (const width of [800, 393, 800, 1280, 393, 1280]) {
      await resizeTo(width)
      expect(one('#account-current-pass'), `the same field at ${width}`).toBe(field)
      expect(document.activeElement, `the focus stays at ${width}`).toBe(field)
      expect([field.value, one<HTMLInputElement>(SEARCH).value]).toEqual(['typed', 'draft'])
    }
  })

  it('keeps the search in the tags and the tags that are open', async () => {
    await open('/document', 1280)
    const filter = () => one<HTMLInputElement>('.tag-tree input')
    const names = () => Array.from(document.querySelectorAll('.tag-tree .tag-name'), (el) => el.textContent)
    filter().value = 'paid'
    filter().dispatchEvent(new Event('input', { bubbles: true }))
    filter().dispatchEvent(new Event('keyup', { bubbles: true }))
    await flushPromises()
    expect(names()).toEqual(['Invoices', 'Paid'])
    await resizeTo(800)
    expect(shown('.tag-tree')).toBe(0)
    await openDrawer()
    expect([filter().value, names()]).toEqual(['paid', ['Invoices', 'Paid']])
    await resizeTo(393)
    expect(filter().value).toBe('paid')
    await resizeTo(1280)
    expect([filter().value, names()]).toEqual(['paid', ['Invoices', 'Paid']])
  })

  it('leaves an open drawer open between the rail and the bar, and closes it for the panel', async () => {
    await open('/document', 800)
    const drawer = await openDrawer()
    const focused = document.activeElement
    for (const width of [393, 800]) {
      await resizeTo(width)
      expect(one(DRAWER)).toBe(drawer)
      expect(document.activeElement).toBe(focused)
    }
    await resizeTo(1280)
    expect(shown(DRAWER)).toBe(0)
    await resizeTo(800)
    expect(shown(DRAWER), 'and it does not come back').toBe(0)
  })

  it('a drawer that outlived its button returns the focus to the one that replaced it', async () => {
    await open('/document', 800)
    const drawer = await openDrawer()
    await resizeTo(393)
    one(`${DRAWER} a[href="#/history"]`).click()
    await drawerGone()
    expect(drawer.isConnected).toBe(false)
    await vi.waitFor(() => expect(document.activeElement).toBe(one(`${BAR} ${MENU}`)))
  })

  it('keeps a branch of the tags that was opened by hand, without any search', async () => {
    await open('/document', 1280)
    const names = () => Array.from(document.querySelectorAll('.tag-tree .tag-name'), (el) => el.textContent)
    expect(names(), 'closed at first').toEqual(['Invoices'])
    one('.tag-tree .p-tree-node-toggle-button').click()
    await flushPromises()
    expect(names()).toEqual(['Invoices', 'Paid'])
    await resizeTo(800)
    await openDrawer()
    expect([one<HTMLInputElement>('.tag-tree input').value, names()]).toEqual(['', ['Invoices', 'Paid']])
    await resizeTo(393)
    expect(names()).toEqual(['Invoices', 'Paid'])
    await resizeTo(1280)
    expect(names()).toEqual(['Invoices', 'Paid'])
  })

  describe('with the account menu open', () => {
    const MENU_LIST = '.p-menu [role="menu"]'
    beforeEach(() => {
      // jsdom knows touch events, and on a touch screen the menu stays open when the window changes.
      const { ontouchstart } = window
      Reflect.deleteProperty(window, 'ontouchstart')
      return () => void (window.ontouchstart = ontouchstart)
    })
    async function openMenu() {
      await open('/document', 1280)
      one('.account-button').click()
      await flushPromises()
      await vi.waitFor(() => expect(document.activeElement).toBe(one(MENU_LIST)))
    }
    const menuGone = () => vi.waitFor(() => expect(shown(MENU_LIST)).toBe(0))

    it.each([1270, 800, 393])('gives the focus back to its button at %s px', async (width) => {
      await openMenu()
      await resizeTo(width)
      await menuGone()
      expect(document.activeElement).toBe(one('.account-button'))
    })

    // Inside one layout as well, where nothing but the menu reacts to the new width.
    it.each([1270, 800])('leaves the focus with another control that has it at %s px', async (width) => {
      await openMenu()
      one(SEARCH).focus()
      await resizeTo(width)
      await menuGone()
      expect(document.activeElement).toBe(one(SEARCH))
    })

    it.each([1270, 800])('leaves the focus in a dialog that opened meanwhile at %s px', async (width) => {
      await openMenu()
      const inDialog = openForeignDialog()
      inDialog.focus()
      await resizeTo(width)
      await menuGone()
      expect(document.activeElement).toBe(inDialog)
    })
  })

  it('leaves the focus with a dialog that takes it during the change', async () => {
    await open('/document', 1280)
    one(`${PANEL} [data-control="document-trash"]`).focus()
    const inDialog = openForeignDialog()
    viewport.resizeTo(800)
    void nextTick(() => inDialog.focus())
    await flushPromises()
    expect(document.activeElement).toBe(inDialog)
  })

  describe('with the drawer open', () => {
    /** The key listeners on the document, which is where the drawer waits for Escape. */
    function watchKeyListeners() {
      const listeners = new Set<unknown>()
      const real = EventTarget.prototype
      vi.spyOn(document, 'addEventListener').mockImplementation((...args: Parameters<typeof real.addEventListener>) => {
        if (args[0] === 'keydown') listeners.add(args[1])
        real.addEventListener.apply(document, args)
      })
      vi.spyOn(document, 'removeEventListener').mockImplementation((...args: Parameters<typeof real.removeEventListener>) => {
        if (args[0] === 'keydown') listeners.delete(args[1])
        real.removeEventListener.apply(document, args)
      })
      return listeners
    }
    afterEach(() => {
      vi.mocked(document.addEventListener).mockRestore()
      vi.mocked(document.removeEventListener).mockRestore()
    })

    it('leaves no listener for Escape behind when the panel replaces it', async () => {
      const listeners = watchKeyListeners()
      await open('/document', 800)
      const before = listeners.size
      for (let round = 0; round < 3; round++) {
        await openDrawer()
        expect(listeners.size, 'the drawer waits for Escape').toBe(before + 1)
        await resizeTo(1280)
        expect(listeners.size).toBe(before)
        await resizeTo(800)
      }
    })

    it('nor when the session ends and the whole shell goes', async () => {
      const listeners = watchKeyListeners()
      await open('/document', 800)
      const before = listeners.size
      await openDrawer()
      expect(listeners.size).toBe(before + 1)
      const auth = useAuthStore()
      auth.user = { ...auth.user, anonymous: true } as typeof auth.user
      await flushPromises()
      expect(shown('[data-shell]')).toBe(0)
      expect(listeners.size).toBe(before)
    })
  })

  const main = '#main-content'
  it.each<[string, number, string, number, string]>([
    ['Documents', 1280, `${PANEL} [data-control="documents"]`, 800, `${RAIL} [data-control="documents"]`],
    ['Documents', 393, `${BAR} [data-control="documents"]`, 1280, `${PANEL} [data-control="documents"]`],
    ['Trash', 800, `${RAIL} [data-control="document-trash"]`, 1280, `${PANEL} [data-control="document-trash"]`],
    // Without a counterpart it goes to the screen, not to the button that opens the rest.
    ['Trash', 800, `${RAIL} [data-control="document-trash"]`, 393, main],
    ['Manage tags', 800, `${RAIL} [data-control="tags"]`, 393, main],
    ['History', 800, `${RAIL} [data-control="history"]`, 393, main],
    ['Settings', 800, `${RAIL} [data-control="settings-hub"]`, 393, main],
    ['a tag', 1280, `${PANEL} .tag-tree-node`, 800, main],
    ['the brand', 1280, `${PANEL} .panel-brand`, 800, main],
    ['Add', 800, `.top-bar ${ADD}`, 393, `${BAR} ${ADD}`],
    ['Add', 393, `${BAR} ${ADD}`, 1280, `.top-bar ${ADD}`],
    ['More', 393, `${BAR} ${MENU}`, 800, `${RAIL} ${MENU}`],
    ['Search', 393, `${BAR} [data-control="search"]`, 800, SEARCH],
    ['More', 393, `${BAR} ${MENU}`, 1280, main],
    ['the handle of the panel', 1280, `${PANEL} [role="separator"]`, 800, main],
  ])('moves the focus of %s from %s px (%s) to its counterpart at %s px', async (_name, from, left, to, expected) => {
    await open('/document', from)
    const control = document.querySelector<HTMLElement>(left)!
    control.focus()
    expect(document.activeElement).toBe(control)
    await resizeTo(to)
    expect(document.activeElement).toBe(one(expected))
  })

  it.each([
    ['a tag', '.tag-tree-node', `${PANEL} .tag-tree-node`],
    ['the brand', '.panel-brand', `${PANEL} .panel-brand`],
    ['the cross', '.p-drawer-close-button', main],
  ])('moves the focus of %s from the drawer into the panel', async (_name, left, expected) => {
    await open('/document', 800)
    const control = (await openDrawer()).querySelector<HTMLElement>(left)!
    control.focus()
    expect(document.activeElement).toBe(control)
    await resizeTo(1280)
    expect(document.activeElement).toBe(document.querySelector(expected))
  })

  it('takes no focus when nothing in the shell had it', async () => {
    await open('/document', 1280)
    ;(document.activeElement as HTMLElement | null)?.blur()
    await resizeTo(393)
    expect(document.activeElement).toBe(document.body)
  })

  it('there and back before the page is drawn changes nothing', async () => {
    await open('/document', 1280)
    const link = one(`${PANEL} [data-control="document-trash"]`)
    link.focus()
    viewport.resizeTo(393)
    viewport.resizeTo(1280)
    await flushPromises()
    expect(document.activeElement).toBe(link)
    expect([shown(PANEL), shown(RAIL), shown(BAR)]).toEqual([1, 0, 0])
  })
})
