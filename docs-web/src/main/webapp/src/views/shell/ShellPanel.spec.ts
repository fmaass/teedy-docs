import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'

// The panel as the app assembles it: real router with its guards, real stores, real shell. Only the HTTP
// client is replaced. A request answers from `responses`, or stays pending.
const http = vi.hoisted(() => ({
  responses: new Map<string, unknown>(),
  writes: [] as string[],
  /** What the document list has asked for, without the paging. */
  lists: [] as Record<string, unknown>[],
}))
vi.mock('../../api/client', () => {
  const get = (url: string, config?: { params?: Record<string, unknown> }) => {
    if (url === '/document/list') {
      const { search, favorites, 'search[searchworkflow]': workflow, 'search[tagMode]': mode } = config!.params!
      http.lists.push(JSON.parse(JSON.stringify({ search, mode, workflow, favorites })))
    }
    if (!http.responses.has(url)) return new Promise(() => {})
    const data = http.responses.get(url)
    return data instanceof Error ? Promise.reject(data) : Promise.resolve(data).then((body) => ({ data: body }))
  }
  const write = (url: string) => {
    http.writes.push(url)
    return new Promise(() => {})
  }
  return { default: { get, post: write, put: write, delete: write } }
})

import { i18n } from '../../i18n'
import router from '../../router'
import { useAuthStore } from '../../stores/auth'
import { useTagFilterStore } from '../../stores/tagFilter'
import { resetSessionClientState } from '../../sessionReset'
import { fakeViewport } from '../../testing/viewport'

vi.setConfig({ testTimeout: 20_000 })

type Role = 'guest' | 'user' | 'administrator'
const MODES = ['side panel', 'drawer'] as const

const DOCUMENTS = [en.ui.documents, '#/document']
const TAGS = [en.ui.manage_tags, '#/tag']
const TRASH = [en.ui.trash, '#/document/trash']
const ACTIVITY = [en.ui.history.title, '#/history']
const SETTINGS = [en.ui.nav.settings, '#/settings']
const PERSONAL = [
  ['User account', '#/settings/account'],
  ['API Keys', '#/settings/api-keys'],
]
const ADMINISTRATION = [
  ['Users', '#/settings/users'],
  ['Groups', '#/settings/groups'],
  ['LDAP authentication', '#/settings/ldap'],
  ['OIDC authentication', '#/settings/oidc'],
  ['Document types', '#/settings/document-types'],
  ['Custom metadata', '#/settings/metadata'],
  ['Vocabularies', '#/settings/vocabulary'],
  ['Auto-tagging rules', '#/settings/tag-rules'],
  ['Workflows', '#/settings/workflow'],
  ['Mail import', '#/settings/inbox'],
  ['Webhooks', '#/settings/webhooks'],
  ['Configuration', '#/settings/config'],
  ['Branding', '#/settings/branding'],
  ['Statistics', '#/settings/stats'],
  ['Monitoring', '#/settings/monitoring'],
]

const TAG_LIST = {
  tags: [
    { id: 'tag-1', name: 'Invoices', color: '#3399cc', parent: null },
    { id: 'tag-2', name: 'Paid', color: '#33cc99', parent: 'tag-1' },
  ],
}

const filter = (id: string, name: string, query: string) => ({
  id, name, query, create_date: 0, published: false, publish_date: null,
})
const shared = (id: string, name: string, query: string, hidden = 0) => ({
  id, name, query, username: 'carol', create_date: 0, publish_date: 0, hidden_tag_count: hidden,
})

let wrapper: VueWrapper | undefined

const useViewport = (narrow: boolean) => void fakeViewport(narrow ? 800 : 1280)

function signIn(role: Role) {
  const auth = useAuthStore()
  auth.user = {
    anonymous: false,
    username: role,
    base_functions: role === 'administrator' ? ['ADMIN'] : [],
  } as unknown as typeof auth.user
  auth.initialized = true
}

/** The stores of a page end with it. One left alive would go on following the router all pages share. */
function closePage() {
  wrapper?.unmount()
  wrapper = undefined
  disposePinia(getActivePinia()!)
}

async function open(path: string, shell: 'old' | 'new' = 'new') {
  localStorage.setItem('teedy-shell', shell)
  await router.push(path)
  wrapper = mount(
    { template: '<router-view />' },
    {
      attachTo: document.body,
      global: {
        // The drawer moves the focus and announces that it has closed from its transition.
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

/** The navigation, wherever this width puts it. */
async function panel(mode: (typeof MODES)[number] = 'side panel'): Promise<HTMLElement> {
  if (mode === 'drawer' && !document.querySelector('.mobile-panel-drawer')) {
    await wrapper!.find('[data-control="menu"]').trigger('click')
    await flushPromises()
  }
  const el = document.querySelector<HTMLElement>(mode === 'drawer' ? '.mobile-panel-drawer' : 'aside.left-panel')
  expect(el, `the ${mode} is on screen`).not.toBeNull()
  return el!
}

const links = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLAnchorElement>('nav a[href]'), (a) => [a.textContent!.trim(), a.getAttribute('href')])
const current = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('nav [aria-current]'), (a) => [a.textContent!.trim(), a.getAttribute('aria-current')])
const linkNamed = (root: HTMLElement, name: string) =>
  Array.from(root.querySelectorAll<HTMLAnchorElement>('nav a')).find((a) => a.textContent!.trim() === name)!
const tagNodes = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('.tag-tree-node[role="button"]'))

beforeEach(() => {
  localStorage.clear()
  http.responses.clear()
  http.writes.length = 0
  http.lists.length = 0
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  useViewport(false)
  setActivePinia(createPinia())
  signIn('administrator')
})

afterEach(() => {
  closePage()
  document.body.replaceChildren()
})

describe.each(MODES)('the navigation in the %s', (mode) => {
  beforeEach(() => useViewport(mode === 'drawer'))

  // Written out on purpose: a destination that appears, disappears or moves has to be a decision.
  it.each<[Role, string, string[][]]>([
    ['guest', '/document', [DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS]],
    ['user', '/document', [DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS]],
    ['administrator', '/document', [DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS]],
    ['guest', '/settings', [DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS, ...PERSONAL]],
    ['user', '/settings', [DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS, ...PERSONAL]],
    ['administrator', '/settings', [DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS, ...PERSONAL, ...ADMINISTRATION]],
  ])('offers a %s on %s exactly the fixed list', async (role, path, expected) => {
    signIn(role)
    await open(path)
    expect(links(await panel(mode))).toEqual(expected)
  })

  it('tells the container that the user has chosen something', async () => {
    http.responses.set('/savedfilter', { saved_filters: [filter('f1', 'Unpaid', 'search=unpaid')], shared_filters: [] })
    http.responses.set('/tag/list', TAG_LIST)
    await open('/history')
    for (const choose of [
      (root: HTMLElement) => linkNamed(root, en.ui.trash).click(),
      (root: HTMLElement) => linkNamed(root, 'Unpaid').click(),
      (root: HTMLElement) => tagNodes(root)[0].click(),
    ]) {
      choose(await panel(mode))
      await flushPromises()
      if (mode === 'drawer') {
        await vi.waitFor(() => expect(document.querySelector('.mobile-panel-drawer')).toBeNull())
      } else {
        await panel(mode)
      }
    }
  })
})

describe('the settings of the new shell', () => {
  const PLACES = { 'side panel': '.panel-settings', hub: '.settings-hub' } as const
  const headings = (root: Element) =>
    Array.from(root.querySelectorAll('.panel-heading, h2'), (el) => el.textContent!.trim())
  const about = (root: Element) =>
    Array.from(root.querySelectorAll<HTMLElement>('button')).filter((el) => el.textContent!.trim().startsWith('About'))
  const dialog = () => document.querySelector('.p-dialog .about-body')
  async function closeDialog() {
    document.querySelector<HTMLElement>('.p-dialog-close-button')!.click()
    await vi.waitFor(() => expect(dialog()).toBeNull())
  }

  it.each(Object.entries(PLACES))('are in four areas below the personal ones in the %s', async (_place, selector) => {
    await open('/settings')
    expect(headings(document.querySelector(selector)!)).toEqual([
      'Personal', 'Access & Users', 'Content Model', 'Integrations', 'System',
    ])
  })

  it.each(Object.entries(PLACES))('end with About in the %s, which opens the dialog', async (_place, selector) => {
    await open('/settings')
    const root = document.querySelector(selector)!
    const [entry, ...others] = about(root)
    expect(others).toEqual([])
    expect(Array.from(root.querySelectorAll('a, button')).at(-1)).toBe(entry)
    entry.focus()
    entry.click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    expect(router.currentRoute.value.fullPath).toBe('/settings')
    await closeDialog()
    await vi.waitFor(() => expect(document.activeElement).toBe(entry))
  })

  it.each(Object.entries(PLACES))('have no About in the %s without the administrator role', async (_place, selector) => {
    signIn('user')
    await open('/settings')
    const root = document.querySelector(selector)!
    expect(headings(root)).toEqual(['Personal'])
    expect(about(root)).toEqual([])
  })

  it('open About from the drawer, which makes way and gives the focus to the menu button', async () => {
    useViewport(true)
    await open('/settings')
    const root = await panel('drawer')
    await vi.waitFor(() => expect(root.contains(document.activeElement)).toBe(true))
    about(root)[0].focus()
    about(root)[0].click()
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    await vi.waitFor(() => expect(document.querySelector('.mobile-panel-drawer')).toBeNull())
    expect(dialog()!.closest('.p-dialog')!.contains(document.activeElement), 'the dialog has the focus').toBe(true)
    await closeDialog()
    await vi.waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-control="menu"]')))
  })

  it.each([
    ['new', 'Mail import', true, 'Mail import is enabled'],
    ['new', 'Mail import', false, 'Mail import is disabled'],
    ['old', 'Inbox scanning', true, 'Inbox scanning is enabled'],
    ['old', 'Inbox scanning', false, 'Inbox scanning is disabled'],
  ] as const)('in the %s shell the page is called %s, and with enabled=%s it says so', async (shell, title, enabled, state) => {
    http.responses.set('/app/config_inbox', { enabled })
    await open('/settings/inbox', shell)
    const page = document.querySelector('.inbox-settings')!
    expect(page.querySelector('h1')!.textContent).toBe(title)
    expect(page.querySelector('.enable-toggle')!.textContent!.trim()).toBe(state)
  })

  it('are in the old shell what they have always been', async () => {
    await open('/settings', 'old')
    const hub = document.querySelector('.settings-hub')!
    expect(headings(hub)).toEqual(['Personal', 'Access & Users', 'Content Model', 'System'])
    expect(Array.from(hub.querySelectorAll('.hub-entry'), (el) => el.getAttribute('href'))).toEqual([
      '#/settings/account',
      '#/settings/api-keys',
      '#/settings/users',
      '#/settings/groups',
      '#/settings/ldap',
      '#/settings/oidc',
      '#/settings/metadata',
      '#/settings/vocabulary',
      '#/settings/tag-rules',
      '#/settings/workflow',
      '#/settings/config',
      '#/settings/branding',
      '#/settings/inbox',
      '#/settings/webhooks',
      '#/settings/stats',
      '#/settings/monitoring',
    ])
    expect(about(hub)).toEqual([])
  })
})

describe('the focus when the drawer closes', () => {
  beforeEach(() => useViewport(true))
  const menu = () => document.querySelector<HTMLElement>('[data-control="menu"]')!
  const closed = () => vi.waitFor(() => expect(document.querySelector('.mobile-panel-drawer')).toBeNull())

  it('returns to the menu button', async () => {
    await open('/document')
    menu().focus()
    const root = await panel('drawer')
    await vi.waitFor(() => expect(root.contains(document.activeElement)).toBe(true))
    linkNamed(root, en.ui.trash).click()
    await closed()
    await vi.waitFor(() => expect(document.activeElement).toBe(menu()))
  })

  it('stays where something else has taken it', async () => {
    await open('/document')
    menu().focus()
    const root = await panel('drawer')
    await vi.waitFor(() => expect(root.contains(document.activeElement)).toBe(true))
    const taker = document.body.appendChild(document.createElement('input'))
    linkNamed(root, en.ui.trash).click()
    taker.focus()
    await closed()
    expect(document.activeElement).toBe(taker)
  })
})

describe('open sections follow the route', () => {
  it.each<[string, string[][]]>([
    ['/document', [[en.ui.documents, 'page']]],
    ['/document/add', [[en.ui.documents, 'true']]],
    ['/document/view/a/content', [[en.ui.documents, 'true']]],
    ['/document/trash', [[en.ui.trash, 'page']]],
    ['/history', [[en.ui.history.title, 'page']]],
    ['/tag', [[en.ui.manage_tags, 'page']]],
    ['/tag/some-tag', [[en.ui.manage_tags, 'true']]],
    ['/settings', [[en.ui.nav.settings, 'page']]],
    ['/settings/monitoring', [[en.ui.nav.settings, 'true'], ['Monitoring', 'page']]],
    // Not-found screens whose address only starts like a section.
    ['/settings-unknown', []],
    ['/tagged', []],
  ])('on a direct visit to %s', async (path, expected) => {
    http.responses.set('/tag/list', TAG_LIST)
    await open(path)
    const root = await panel()
    expect(current(root)).toEqual(expected)
    expect(root.querySelector('.panel-settings') !== null, 'the settings sections').toBe(/^\/settings(\/|$)/.test(path))
    // The tag management screen brings the tree it works on.
    expect(root.querySelector('.tag-tree') !== null, 'the tag tree').toBe(!/^\/(tag|settings)(\/|$)/.test(path))
  })

  it('and change with it in both directions', async () => {
    await open('/document')
    const root = await panel()
    for (const [path, open] of [['/settings/account', true], ['/document', false], ['/settings', true]] as const) {
      await router.push(path)
      await flushPromises()
      expect(root.querySelector('.panel-settings') !== null, path).toBe(open)
    }
  })

  it.each<Role>(['guest', 'user'])('a %s sent away from an administrator address ends with closed settings', async (role) => {
    signIn(role)
    await open('/settings/users')
    expect(router.currentRoute.value.name).toBe('documents')
    const root = await panel()
    expect(links(root)).toEqual([DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS])
    expect(current(root)).toEqual([[en.ui.documents, 'page']])
  })

  it('names the settings sections and what is in them', async () => {
    await open('/settings/account')
    const root = await panel()
    const sections = Array.from(root.querySelectorAll('.panel-settings ul'), (ul) => [
      document.getElementById(ul.getAttribute('aria-labelledby')!)!.textContent!.trim(),
      ul.querySelectorAll('a, button').length,
    ])
    expect(sections).toEqual([
      [en.ui.nav.personal, 2],
      [en.ui.nav.group_access, 4],
      [en.ui.nav.group_content, 5],
      [en.ui.nav.group_integrations, 2],
      [en.ui.nav.group_system, 5],
    ])
  })
})

describe('documents and tags', () => {
  beforeEach(() => http.responses.set('/tag/list', TAG_LIST))

  it('returns to Documents with the filter that was set', async () => {
    await open('/document?tags=tag-1&search=unpaid')
    await router.push('/settings/account')
    await flushPromises()
    linkNamed(await panel(), en.ui.documents).click()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('documents')
    expect(router.currentRoute.value.query).toEqual({ tags: 'tag-1', search: 'unpaid' })
    expect([...useTagFilterStore().selectedTagIds]).toEqual(['tag-1'])
  })

  it('filters by a tag, then excludes it, and shows both states', async () => {
    await open('/history')
    tagNodes(await panel())[0].click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document?tags=tag-1')
    expect(tagNodes(await panel())[0].getAttribute('aria-pressed')).toBe('true')
    tagNodes(await panel())[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document?exclude=tag-1')
    expect(tagNodes(await panel())[0].classList).toContain('tag-excluded')
  })

  it('switches between AND and OR and between tree and facets', async () => {
    await open('/document')
    const store = useTagFilterStore()
    const root = await panel()
    const button = (label: string) =>
      Array.from(root.querySelectorAll<HTMLElement>('.p-togglebutton')).find((b) => b.textContent!.trim() === label)!
    button(en.ui.mode_or).click()
    button(en.ui.facets_view).click()
    await flushPromises()
    expect([store.tagMode, store.viewMode]).toEqual(['or', 'facets'])
    expect(root.querySelector('.p-tree-filter-input')).toBeNull()
  })
})

describe('saved filters', () => {
  const MINE = [filter('f2', 'zebra', 'tags=tag-1'), filter('f1', 'Apple', 'search=apple&mode=or')]
  const OTHERS = [shared('s1', 'Board', 'search=board'), shared('s2', 'Secret', '', 2)]
  const rows = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('.panel-filter'), (row) =>
      Array.from(row.children, (part) => part.textContent!.trim()).join(' '),
    )

  beforeEach(() => http.responses.set('/tag/list', TAG_LIST))

  it('lists the own ones and those of others, by name, without any control to change them', async () => {
    const saved = { saved_filters: [...MINE], shared_filters: [...OTHERS] }
    http.responses.set('/savedfilter', saved)
    await open('/history')
    const root = await panel()
    expect(rows(root)).toEqual(['Apple', 'zebra', 'Board by carol', 'Secret by carol'])
    expect(root.querySelectorAll('.panel-filters button')).toHaveLength(0)
    expect(saved.saved_filters, 'the shared cache keeps its order').toEqual(MINE)
    expect(http.writes).toEqual([])
  })

  it('opens one from any screen, with its criteria in place of the current ones', async () => {
    http.responses.set('/savedfilter', { saved_filters: MINE, shared_filters: OTHERS })
    await open('/document?tags=tag-2&search=old')
    await router.push('/settings/account')
    await flushPromises()
    expect(current(await panel())).toEqual([[en.ui.nav.settings, 'true'], ['User account', 'page']])

    linkNamed(await panel(), 'Apple').click()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('documents')
    expect(router.currentRoute.value.query).toEqual({ search: 'apple', mode: 'or', filter: 'f1' })
    const store = useTagFilterStore()
    expect([[...store.selectedTagIds], store.searchText, store.tagMode]).toEqual([[], 'apple', 'or'])
    expect(current(await panel())).toEqual([[en.ui.documents, 'page'], ['Apple', 'true']])
  })

  it('marks none of them as current on an unfiltered list', async () => {
    http.responses.set('/savedfilter', { saved_filters: MINE, shared_filters: [] })
    await open('/document')
    expect(current(await panel())).toEqual([[en.ui.documents, 'page']])
  })

  it('says so when the criteria have been changed since', async () => {
    http.responses.set('/savedfilter', { saved_filters: MINE, shared_filters: [] })
    await open('/document?search=apple&mode=or&tags=tag-1&filter=f1')
    const root = await panel()
    expect(rows(root)).toEqual(['Apple (modified)', 'zebra'])
    expect(current(root)).toEqual([[en.ui.documents, 'page']])
  })

  it('does not offer a filter with tags this account cannot see', async () => {
    http.responses.set('/savedfilter', { saved_filters: [], shared_filters: OTHERS })
    await open('/document')
    const root = await panel()
    const secret = root.querySelector('.panel-filter [aria-disabled="true"]')!
    expect(secret.getAttribute('aria-label')).toBe(en.ui.saved_filters.unavailable_label.replace('{name}', 'Secret'))
    expect(secret.hasAttribute('href')).toBe(false)
    ;(secret as HTMLElement).click()
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document')
  })

  it.each([
    ['there are none', { saved_filters: [], shared_filters: [] }],
    ['they cannot be loaded', new Error('unavailable')],
  ])('takes no room and leaves the rest alone when %s', async (_case, answer) => {
    http.responses.set('/savedfilter', answer)
    await open('/document')
    const root = await panel()
    expect(root.querySelector('.panel-filters')).toBeNull()
    expect(links(root)).toEqual([DOCUMENTS, TAGS, TRASH, ACTIVITY, SETTINGS])
  })
})

// The address can be right and the list still show something else, so these look at what it asks for.
describe('what the list asks for when it is entered from the panel', () => {
  beforeEach(() => {
    http.responses.set('/tag/list', TAG_LIST)
    http.responses.set('/savedfilter', {
      saved_filters: [
        filter('mine', 'Assigned', 'workflow=me'),
        filter('inv', 'Invoice', 'search=invoice'),
        filter('both', 'Both tags', 'tags=tag-1,tag-2'),
      ],
      shared_filters: [],
    })
  })

  const brand = (root: HTMLElement) => root.querySelector<HTMLAnchorElement>('.panel-brand')!
  /** One step through the history of the browser, up to and including what the arrival asks for. */
  async function step(direction: 'back' | 'forward', expected: string) {
    http.lists.length = 0
    const arrived = new Promise<void>((resolve) => {
      const stop = router.afterEach(() => {
        stop()
        resolve()
      })
    })
    router[direction]()
    await arrived
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(expected)
  }
  async function leaveFor(path: string) {
    await router.push(path)
    await flushPromises()
    http.lists.length = 0
  }
  async function enterBy(link: (root: HTMLElement) => HTMLAnchorElement) {
    link(await panel()).click()
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('documents')
    expect(http.lists.length, 'the list has asked').toBeGreaterThan(0)
  }

  it.each([
    ['workflow=me', { workflow: 'me' }],
    ['favorites=me', { favorites: 'me' }],
    ['search=invoice&workflow=me&favorites=me', { search: 'invoice', workflow: 'me', favorites: 'me' }],
    ['tags=tag-1,tag-2&mode=or&filter=old&workflow=me', { search: 'tag:Invoices tag:Paid', mode: 'or', workflow: 'me' }],
  ])('Documents gives %s back from every other screen', async (query, asked) => {
    for (const path of ['/history', '/settings/account', '/tag', '/document/view/a/content']) {
      await open(`/document?${query}`)
      const left = router.currentRoute.value.fullPath
      await leaveFor(path)
      await enterBy((root) => linkNamed(root, en.ui.documents))
      expect(decodeURIComponent(router.currentRoute.value.fullPath), path).toBe(decodeURIComponent(left))
      expect(http.lists, path).toEqual([asked])
      closePage()
      setActivePinia(createPinia())
      signIn('administrator')
    }
  })

  it('Documents gives a filter back that was left before its tags had loaded', async () => {
    http.responses.delete('/tag/list')
    await open('/document?tags=tag-1&exclude=tag-2&search=invoice')
    await leaveFor('/settings')
    expect(linkNamed(await panel(), en.ui.documents).getAttribute('href')).toBe(
      '#/document?tags=tag-1&exclude=tag-2&search=invoice',
    )
  })

  it('Documents follows a change made since, also for a list that was opened by address', async () => {
    let loaded: (body: unknown) => void = () => {}
    http.responses.set('/tag/list', new Promise((resolve) => (loaded = resolve)))
    await open('/document?tags=tag-1,tag-2')
    loaded(TAG_LIST)
    await flushPromises()
    await leaveFor('/history')
    useTagFilterStore().tagMode = 'or'
    await enterBy((root) => linkNamed(root, en.ui.documents))
    expect(http.lists).toEqual([{ search: 'tag:Invoices tag:Paid', mode: 'or' }])
  })

  it('the next session does not get the list the last one left', async () => {
    await open('/document?search=invoice&workflow=me&favorites=me&filter=x')
    await leaveFor('/history')
    resetSessionClientState(true)
    await flushPromises()
    expect(linkNamed(await panel(), en.ui.documents).getAttribute('href')).toBe('#/document')
    await enterBy((root) => linkNamed(root, en.ui.documents))
    expect(http.lists).toEqual([{}])
  })

  it('a saved filter replaces a search it does not mention', async () => {
    await open('/document?search=invoice&tags=tag-1')
    await leaveFor('/settings')
    await enterBy((root) => linkNamed(root, 'Assigned'))
    expect(router.currentRoute.value.query).toEqual({ workflow: 'me', filter: 'mine' })
    expect(http.lists).toEqual([{ workflow: 'me' }])
  })

  it('the brand leads to the unfiltered list', async () => {
    await open('/document?search=invoice&tags=tag-1&mode=or&favorites=me')
    await leaveFor('/settings')
    await enterBy(brand)
    expect(router.currentRoute.value.fullPath).toBe('/document')
    expect(http.lists).toEqual([{}])
  })

  it('a saved filter with the criteria that were set last still wins over a change made since', async () => {
    await open('/document?tags=tag-1,tag-2')
    await leaveFor('/history')
    // The switch between AND and OR is in reach here and does not lead to the list.
    useTagFilterStore().tagMode = 'or'
    useTagFilterStore().searchText = 'typed'
    await enterBy((root) => linkNamed(root, 'Both tags'))
    expect(router.currentRoute.value.query).toEqual({ tags: 'tag-1,tag-2', filter: 'both' })
    expect(http.lists).toEqual([{ search: 'tag:Invoices tag:Paid', mode: 'and' }])
    // The text typed before would arrive after its delay.
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(http.lists).toHaveLength(1)
  })

  it('back and forward show what the address says', async () => {
    await open('/document?workflow=me')
    await leaveFor('/settings')
    await enterBy((root) => linkNamed(root, 'Invoice'))
    const invoice = router.currentRoute.value.fullPath
    await step('back', '/settings')
    await step('back', '/document?workflow=me')
    expect(http.lists).toEqual([{ workflow: 'me' }])
    await step('forward', '/settings')
    await step('forward', invoice)
    expect(http.lists).toEqual([{ search: 'invoice' }])
    await step('back', '/settings')
    await step('back', '/document?workflow=me')
    expect(http.lists).toEqual([{ workflow: 'me' }])
  })

  it.each([
    ['no query at all', {}, {}],
    ['only an assignment', { workflow: 'me' }, { workflow: 'me' }],
    ['a search', { search: 'other' }, { search: 'other' }],
    ['the criteria that were set last', { search: 'invoice' }, { search: 'invoice' }],
  ])('a navigation by code with %s shows what the address says', async (_case, query, asked) => {
    await open('/document?search=invoice')
    await leaveFor('/settings')
    // A change that has not reached any address.
    useTagFilterStore().tagMode = 'or'
    await router.push({ name: 'documents', query })
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual(query)
    expect(http.lists).toEqual([asked])
    expect(useTagFilterStore().tagMode).toBe('and')
  })

  it('the brand drops text typed into the list that has not reached the address', async () => {
    await open('/document')
    useTagFilterStore().searchText = 'typed'
    await flushPromises()
    brand(await panel()).click()
    await flushPromises()
    http.lists.length = 0
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(useTagFilterStore().searchText).toBe('')
    expect(http.lists).toEqual([])
  })

  // The router takes both spellings for the same address. Writing the one over the other must not count as
  // a repeated click, which reads the address, which writes it again, without an end.
  it.each(['/document?tags=tag-1%2Ctag-2&search=a%20b', '/document?tags=tag-1,tag-2&search=a+b'])(
    '%s is read once',
    async (address) => {
      const replace = router.replace
      let writes = 0
      const spy = vi.spyOn(router, 'replace').mockImplementation((to) => {
        if (++writes > 5) throw new Error('the address is written over and over')
        return replace(to)
      })
      try {
        await open('/settings')
        await router.push(address)
        await flushPromises()
        expect(http.lists).toEqual([{ search: 'tag:Invoices tag:Paid a b', mode: 'and' }])
        expect(writes).toBeLessThanOrEqual(1)
      } finally {
        spy.mockRestore()
      }
    },
  )

  describe('while a search is still being typed into the list', () => {
    const afterThePause = () => new Promise((resolve) => setTimeout(resolve, 350))
    async function type(text: string) {
      useTagFilterStore().searchText = text
      await flushPromises()
      http.lists.length = 0
    }
    async function settled(address: string, asked: object[]) {
      await flushPromises()
      await afterThePause()
      await flushPromises()
      expect(decodeURIComponent(router.currentRoute.value.fullPath)).toBe(address)
      expect(http.lists).toEqual(asked)
      expect(useTagFilterStore().searchText).toBe(String(router.currentRoute.value.query.search ?? ''))
    }
    it.each([
      ['a saved filter', { saved_filters: [filter('f', 'Filter', 'workflow=me')], shared_filters: [] }, { workflow: 'me' }],
      ['a filter for favorites', { saved_filters: [filter('f', 'Filter', 'favorites=me')], shared_filters: [] }, { favorites: 'me' }],
      ['a published filter', { saved_filters: [], shared_filters: [shared('f', 'Filter', 'workflow=me')] }, { workflow: 'me' }],
    ])('%s asks once for exactly its criteria', async (_case, answer, asked) => {
      http.responses.set('/savedfilter', answer)
      const address = `/document?${new URLSearchParams(asked as Record<string, string>)}&filter=f`
      await open('/document')
      await type('invoice')
      linkNamed(await panel(), 'Filter').click()
      await settled(address, [asked])
    })

    it('the brand asks once for everything', async () => {
      await open('/document?workflow=me')
      await type('invoice')
      brand(await panel()).click()
      await settled('/document', [{}])
    })

    it.each(['/document', '/document?workflow=me', '/document?search=other'])(
      'Documents keeps %s as its address says',
      async (address) => {
        await open(address)
        await type('invoice')
        linkNamed(await panel(), en.ui.documents).click()
        await settled(address, [])
      },
    )

    it('back and forward between two lists ask once for what their address says', async () => {
      await open('/document?workflow=me')
      await router.push('/document?favorites=me')
      await flushPromises()
      await type('invoice')
      await step('back', '/document?workflow=me')
      await settled('/document?workflow=me', [{ workflow: 'me' }])
      await type('invoice')
      await step('forward', '/document?favorites=me')
      await settled('/document?favorites=me', [{ favorites: 'me' }])
    })

    // The list writes its own changes into its address, and these must not cost the text.
    it('a tag chosen on the list keeps the text', async () => {
      await open('/document')
      await type('invoice')
      tagNodes(await panel())[0].click()
      await settled('/document?tags=tag-1&search=invoice', [
        { search: 'tag:Invoices' },
        { search: 'tag:Invoices invoice' },
      ])
    })

    it('text typed on while the search before it goes into the address is kept', async () => {
      await open('/document')
      await type('inv')
      const stop = router.beforeEach(() => {
        stop()
        useTagFilterStore().searchText = 'invoice'
      })
      await afterThePause()
      await settled('/document?search=invoice', [{ search: 'inv' }, { search: 'invoice' }])
    })

    it('the favorites of the list itself keep the text', async () => {
      await open('/document')
      await type('invoice')
      const toggle = wrapper!.findAll('.wf-filter-row button').find((b) => b.text() === en.ui.favorite.filter)!
      await toggle.trigger('click')
      await settled('/document?search=invoice&favorites=me', [{ favorites: 'me' }, { search: 'invoice', favorites: 'me' }])
    })

    it('the old shell still searches for the text after its brand was used', async () => {
      await open('/document?workflow=me', 'old')
      await type('invoice')
      brand(await panel()).click()
      await settled('/document?search=invoice', [{}, { search: 'invoice' }])
    })
  })

  it('the list does not correct what is being typed into it', async () => {
    await open('/document?search=invoice')
    useTagFilterStore().searchText = 'invoice '
    await new Promise((resolve) => setTimeout(resolve, 350))
    await flushPromises()
    expect(useTagFilterStore().searchText).toBe('invoice ')
  })

  it('a tag chosen on another screen is added to the filter that was set', async () => {
    await open('/document?search=invoice')
    for (const choose of [
      async () => tagNodes(await panel())[0].click(),
      async () => useTagFilterStore().selectTag('tag-2'),
    ]) {
      await leaveFor('/history')
      await choose()
      await flushPromises()
      expect(http.lists).toHaveLength(1)
      expect(http.lists[0].search).toContain('invoice')
    }
    expect(http.lists).toEqual([{ search: 'tag:Invoices tag:Paid invoice', mode: 'and' }])
  })

  it('the documents of a tag replace the filter that was set', async () => {
    await open('/document?search=invoice&workflow=me')
    await leaveFor('/tag')
    useTagFilterStore().showDocumentsForTag('tag-1')
    await flushPromises()
    expect(http.lists).toEqual([{ search: 'tag:Invoices' }])
  })

  // These lead back without a word about a filter, so the one that was set has to survive.
  const waysBack: [string, string, () => void][] = [
    ['the way back of a document opened without the list', '/document/view/a/content', () => wrapper!.find('.back-link').trigger('click')],
    ['the way back of an unknown address', '/nowhere', () => wrapper!.find('.not-found-link').trigger('click')],
    ['a document that does not exist', '/history', () => {
      http.responses.set('/document/gone', new Error('not found'))
      void router.push('/document/view/gone/content')
    }],
  ]
  it.each(waysBack)('%s keeps the filter', async (_case, path, goBack) => {
    await open('/document?search=invoice&favorites=me')
    await leaveFor(path)
    goBack()
    await vi.waitFor(() => expect(http.lists.length).toBeGreaterThan(0))
    await flushPromises()
    expect(router.currentRoute.value.query).toEqual({ search: 'invoice', favorites: 'me' })
    expect(http.lists).toEqual([{ search: 'invoice', favorites: 'me' }])
  })
  it.each(waysBack)('in the old shell %s leads where it always did', async (_case, path, goBack) => {
    await open('/document?search=invoice&favorites=me', 'old')
    await leaveFor(path)
    goBack()
    await vi.waitFor(() => expect(http.lists.length).toBeGreaterThan(0))
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document')
    expect(http.lists).toEqual([{ search: 'invoice' }])
  })

  it('a click that opens another tab changes nothing here', async () => {
    await open('/document?search=invoice')
    await leaveFor('/history')
    brand(await panel()).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('history')
    await enterBy((root) => linkNamed(root, en.ui.documents))
    expect(http.lists).toEqual([{ search: 'invoice' }])
  })

  it('a link the leave guard holds back changes nothing', async () => {
    await open('/document?search=invoice')
    await leaveFor('/history')
    const stop = router.beforeEach(() => false)
    linkNamed(await panel(), 'Assigned').click()
    await flushPromises()
    stop()
    expect(useTagFilterStore().searchText).toBe('invoice')
    await enterBy((root) => linkNamed(root, en.ui.documents))
    expect(http.lists).toEqual([{ search: 'invoice' }])
  })

  // The old shell has always kept the search when its brand is used from another screen.
  it('the old shell asks for what it always did', async () => {
    await open('/document?search=invoice', 'old')
    await leaveFor('/settings')
    await enterBy(brand)
    expect(router.currentRoute.value.fullPath).toBe('/document')
    expect(http.lists).toEqual([{ search: 'invoice' }])
  })
})

describe('the frame of the panel', () => {
  it.each(['/document', '/tag', '/settings'])('shows the version on %s as soon as it is known', async (path) => {
    http.responses.set('/app', { current_version: '3.9.0' })
    await open(path)
    expect((await panel()).querySelector('.panel-footer-version')?.textContent).toBe('v3.9.0')
  })

  it('shows no empty footer without a version and links', async () => {
    await open('/document')
    expect((await panel()).querySelector('.panel-footer')).toBeNull()
  })

  it.each(MODES)('shows the configured links in the %s, in their order and safe to open', async (mode) => {
    useViewport(mode === 'drawer')
    http.responses.set('/app', {
      footer_links: [
        { label: 'Privacy', url: 'https://example.com/privacy' },
        { label: 'Imprint', url: 'https://example.com/imprint' },
      ],
    })
    await open('/document')
    const found = Array.from((await panel(mode)).querySelectorAll('.panel-footer a'), (a) =>
      ['href', 'target', 'rel'].map((name) => a.getAttribute(name)).concat(a.textContent!.trim()),
    )
    expect(found).toEqual([
      ['https://example.com/privacy', '_blank', 'noopener noreferrer', 'Privacy'],
      ['https://example.com/imprint', '_blank', 'noopener noreferrer', 'Imprint'],
    ])
  })

  describe('brand', () => {
    const theme = (values: object) => http.responses.set('/theme', values)
    const brand = async (mode: (typeof MODES)[number]) => (await panel(mode)).querySelector<HTMLElement>('.panel-brand')!
    const logo = async (mode: (typeof MODES)[number]) => (await brand(mode)).querySelector('img')

    it.each(MODES)('shows the configured name in the %s and leads to the unfiltered list', async (mode) => {
      useViewport(mode === 'drawer')
      theme({ name: 'Contoso Archive', logo_version: 0 })
      await open('/document?search=unpaid')
      expect((await brand(mode)).textContent!.trim()).toBe('Contoso Archive')
      expect((await brand(mode)).getAttribute('href')).toBe('#/document')
      expect(await logo(mode)).toBeNull()
    })

    it('falls back to the product name', async () => {
      theme({ name: '  ', logo_version: 0 })
      await open('/document')
      expect((await brand('side panel')).textContent!.trim()).toBe('Teedy')
    })

    it.each(MODES)('shows the custom logo in the %s, and only the name once it fails to load', async (mode) => {
      useViewport(mode === 'drawer')
      theme({ name: 'Contoso Archive', logo_version: 42 })
      await open('/document')
      expect((await logo(mode))!.getAttribute('src')).toMatch(/\/theme\/image\/logo\?v=42$/)
      ;(await logo(mode))!.dispatchEvent(new Event('error'))
      await flushPromises()
      expect(await logo(mode)).toBeNull()
      expect((await brand(mode)).textContent!.trim()).toBe('Contoso Archive')
    })
  })

  describe('width', () => {
    const width = async () => (await panel()).style.width
    const handle = async () => (await panel()).querySelector<HTMLElement>('[role="separator"]')!
    const stored = () => localStorage.getItem('teedy_tag_panel_width')

    it('says what it resizes', async () => {
      expect((await handle()).getAttribute('aria-label')).toBe('Resize navigation panel')
    })

    beforeEach(async () => {
      window.innerWidth = 1280
      await open('/document')
      expect(await width()).toBe('250px')
    })

    it('follows the pointer until it is released', async () => {
      ;(await handle()).dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 250, bubbles: true }))
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 330 }))
      await flushPromises()
      expect(await width()).toBe('330px')
      window.dispatchEvent(new MouseEvent('pointerup'))
      window.dispatchEvent(new MouseEvent('pointermove', { clientX: 400 }))
      await flushPromises()
      expect([await width(), stored()]).toEqual(['330px', '330'])
    })

    it('answers the arrow keys, Home and End, and says its value', async () => {
      for (const [key, expected] of [['ArrowRight', 266], ['ArrowLeft', 250], ['End', 480], ['Home', 200]] as const) {
        ;(await handle()).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
        await flushPromises()
        expect([await width(), (await handle()).getAttribute('aria-valuenow')], key).toEqual([`${expected}px`, `${expected}`])
      }
      expect(stored()).toBe('200')
    })

    it('returns to the default on a double click', async () => {
      ;(await handle()).dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      ;(await handle()).dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await flushPromises()
      expect([await width(), stored()]).toEqual(['250px', '250'])
    })
  })
})
