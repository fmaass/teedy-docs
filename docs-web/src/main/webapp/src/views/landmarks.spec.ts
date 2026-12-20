import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../locale/en.json'

// Mounts each REAL shell on the REAL route table, so the landmarks and headings are counted on the
// screens as they are assembled in the app. Only the HTTP client is replaced: a request answers
// from `responses`, or stays pending, which is each screen's loading state.
const responses = vi.hoisted(() => new Map<string, unknown>())
vi.mock('../api/client', () => {
  const answer = (url: string) => {
    if (!responses.has(url)) return new Promise(() => {})
    const data = responses.get(url)
    return data instanceof Error ? Promise.reject(data) : Promise.resolve({ data })
  }
  return { default: { get: answer, post: answer, put: answer, delete: answer } }
})

import { i18n } from '../i18n'
import router from '../router'
import { useAuthStore } from '../stores/auth'

// Each case loads a whole screen on first use, which a busy runner can stretch past the 5s default.
vi.setConfig({ testTimeout: 20_000 })

const DOC_ID = '0b5d9a52-6c34-4a8e-9f0e-3d2a1c7b4e10'
const DOC = {
  id: DOC_ID,
  title: 'Quarterly invoice',
  description: '<h1>Heading the author typed</h1><p>Body</p>',
  language: 'eng',
  create_date: 0,
  update_date: 0,
  creator: 'admin',
  tags: [],
  files: [],
  acls: [],
  inherited_acls: [],
  contributors: [],
  relations: [],
  metadata: [],
  shared: false,
  writable: true,
}

let wrapper: VueWrapper

async function open(path: string) {
  await router.push(path)
  wrapper = mount(
    { template: '<router-view />' },
    {
      attachTo: document.body,
      global: {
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
  return wrapper
}

/** Page headings the application provides; headings inside authored rich text do not count. */
function pageHeadings(): string[] {
  return wrapper
    .findAll('h1')
    .filter((h1) => !h1.element.closest('.doc-description'))
    .map((h1) => h1.text())
}

function useViewport(mobile: boolean) {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: mobile,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  )
}

beforeEach(() => {
  localStorage.clear()
  responses.clear()
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  useViewport(false)
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = { anonymous: false, username: 'admin', base_functions: ['ADMIN'] } as unknown as typeof auth.user
  auth.initialized = true
})

const SHELLS = ['old', 'new'] as const

/** Selects the shell and makes sure afterwards that it is the one the case looked at. */
function useShell(shell: (typeof SHELLS)[number]) {
  beforeEach(() => localStorage.setItem('teedy-shell', shell))
  afterEach(() => {
    expect(wrapper.findAll('[data-shell]').map((root) => root.attributes('data-shell'))).toEqual([shell])
  })
}

describe.each(SHELLS)('landmarks of the %s shell', (shell) => {
  useShell(shell)

  it('puts the routed screen in the one main landmark', async () => {
    await open('/settings')
    const mains = wrapper.findAll('main')
    expect(mains).toHaveLength(1)
    expect(mains[0].classes()).toContain('app-content')
    expect(mains[0].find('.settings-hub').exists()).toBe(true)
  })

  it('offers the skip link as the first focusable element', async () => {
    await open('/settings')
    const focusable = wrapper.findAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')
    expect(focusable[0].text()).toBe(en.ui.skip_to_content)
  })

  it('moves focus to the main landmark without touching the hash route or its query', async () => {
    await open('/document?search=invoice')
    const before = window.location.hash
    expect(before).toBe('#/document?search=invoice')

    const skip = wrapper.findAll('a').find((a) => a.text() === en.ui.skip_to_content)!
    ;(skip.element as HTMLAnchorElement).focus()
    // dispatchEvent answers false only when the default action was cancelled. jsdom follows a hash link
    // later than this test looks, so the unchanged address below would not prove that by itself.
    const followed = skip.element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await flushPromises()

    expect(followed).toBe(false)

    expect(document.activeElement).toBe(wrapper.find('main').element)
    expect(window.location.hash).toBe(before)
    expect(router.currentRoute.value.fullPath).toBe('/document?search=invoice')
  })

  // The new shell has one navigation that opens at the current section, the old one swaps in a second.
  it.each(
    shell === 'new'
      ? [
          ['/document', [en.ui.nav.primary]],
          ['/tag', [en.ui.nav.primary]],
          ['/settings/account', [en.ui.nav.primary]],
        ]
      : [
          ['/document', [en.ui.nav.primary]],
          ['/tag', [en.ui.tags_page.title, en.ui.nav.primary]],
          ['/settings/account', [en.ui.nav.settings, en.ui.nav.primary]],
        ],
  )('labels every navigation in the side panel on %s', async (path, labels) => {
    await open(path as string)
    const navs = wrapper.find('aside.left-panel').findAll('nav')
    expect(navs.map((n) => n.attributes('aria-label'))).toEqual(labels)
  })

  it.each<[string, string[][]]>([
    ...(shell === 'new'
      ? ([
          ['/settings/users', [['/settings', 'true'], ['/settings/users', 'page']]],
          ['/tag', [['/tag', 'page']]],
          ['/history', [['/history', 'page']]],
        ] as [string, string[][]][])
      : ([
          ['/settings/users', [['/settings/users', 'page'], ['/settings', 'true']]],
          ['/tag', [['/tag', 'page'], ['/tag', 'page']]],
          ['/history', []],
        ] as [string, string[][]][])),
    ['/settings', [['/settings', 'page']]],
    ['/tag/some-tag', [['/tag', 'true']]],
    // Not-found screens whose address only starts like a section.
    ['/settings-unknown', []],
    ['/tagged', []],
  ])('marks the page itself and the section it belongs to on %s', async (path, current) => {
    await open(path)
    const links = wrapper.find('aside.left-panel').findAll('nav a[aria-current]')
    expect(links.map((a) => [a.attributes('href'), a.attributes('aria-current')])).toEqual(
      current.map(([p, value]) => [`#${p}`, value]),
    )
  })

  it('labels the navigation and marks the active link in the mobile drawer', async () => {
    useViewport(true)
    await open('/settings/users')
    const opener = shell === 'new' ? '[data-control="menu"]' : `button[aria-label="${en.ui.menu}"]`
    await wrapper.find(opener).trigger('click')
    await flushPromises()
    const navs = Array.from(document.querySelectorAll('.mobile-panel-drawer nav'))
    expect(navs.map((n) => n.getAttribute('aria-label'))).toEqual(
      shell === 'new' ? [en.ui.nav.primary] : [en.ui.nav.settings, en.ui.nav.primary],
    )
    const current = Array.from(document.querySelectorAll('.mobile-panel-drawer nav a[aria-current]'))
    const marked = [['#/settings/users', 'page'], ['#/settings', 'true']]
    expect(current.map((a) => [a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual(
      shell === 'new' ? marked.reverse() : marked,
    )
  })
})

describe.each(SHELLS)('one page heading per screen in the %s shell', (shell) => {
  useShell(shell)

  it.each([
    ['/settings/account', en.ui.account.title],
    ['/settings/api-keys', en.ui.apikeys.title],
    ['/settings/users', en.ui.users.title],
    ['/settings/groups', en.ui.groups.title],
    ['/settings/ldap', en.ui.ldap.title],
    ['/settings/oidc', en.ui.oidc.title],
    ['/settings/metadata', en.ui.metadata.title],
    ['/settings/vocabulary', en.ui.vocabulary.title],
    ['/settings/tag-rules', en.ui.tag_rules.title],
    ['/settings/workflow', en.ui.workflow_admin.title],
    ['/settings/config', en.ui.config.title],
    ['/settings/branding', en.ui.branding.title],
    ['/settings/inbox', shell === 'new' ? 'Mail import' : 'Inbox scanning'],
    ['/settings/webhooks', en.ui.webhooks.title],
    ['/settings/stats', en.ui.stats.title],
    ['/settings/monitoring', en.ui.monitoring.title],
  ])('%s has its visible title as the only h1', async (path, title) => {
    await open(path)
    expect(pageHeadings()).toEqual([title])
    expect(wrapper.find('h1').classes()).not.toContain('p-hidden-accessible')
    // The title moved up; it must not also survive one level down.
    expect(wrapper.findAll('h2').map((h) => h.text())).not.toContain(title)
  })

  it.each([
    ['/settings', en.ui.settings.hub.heading],
    ['/tag', en.ui.tags_page.title],
    ['/history', en.ui.history.title],
    ['/document/trash', en.ui.trash],
    ['/document/add', en.ui.new_document],
    ['/no-such-page', en.ui.not_found.title],
  ])('%s keeps its single h1', async (path, title) => {
    await open(path)
    expect(pageHeadings()).toEqual([title])
  })

  it('the document list has one while its documents load', async () => {
    await open('/document')
    expect(pageHeadings()).toEqual([en.ui.documents])
    expect(wrapper.find('.doc-list-page h1').classes()).toContain('p-hidden-accessible')
  })

  it('the document list has one when there is nothing to list', async () => {
    responses.set('/document/list', { documents: [], total: 0 })
    await open('/document')
    expect(wrapper.find('.doc-list-page').text()).toContain(en.ui.no_documents_yet)
    expect(pageHeadings()).toEqual([en.ui.documents])
  })

  it('a document has one while it loads', async () => {
    await open(`/document/view/${DOC_ID}/content`)
    expect(wrapper.find('.doc-view-loading').exists()).toBe(true)
    expect(pageHeadings()).toEqual([en.loading])
  })

  it('a document that cannot be opened has one until the redirect to the list lands', async () => {
    responses.set(`/document/${DOC_ID}`, new Error('gone'))
    await router.push(`/document/view/${DOC_ID}/content`)
    const push = vi.spyOn(router, 'push').mockResolvedValue(undefined)
    await open(`/document/view/${DOC_ID}/content`)
    expect(push).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'documents' }))
    expect(pageHeadings()).toEqual([en.ui.document_not_found])
    push.mockRestore()
  })

  it.each(['content', 'text', 'permissions', 'workflow', 'activity', 'comments'])(
    'a loaded document has its title as the only one on the %s tab',
    async (tab) => {
      responses.set(`/document/${DOC_ID}`, DOC)
      await open(`/document/view/${DOC_ID}/${tab}`)
      expect(pageHeadings()).toEqual([DOC.title])
    },
  )

  it('a heading typed into a description is left alone and not counted', async () => {
    responses.set(`/document/${DOC_ID}`, DOC)
    await open(`/document/view/${DOC_ID}/content`)
    expect(wrapper.find('.doc-description h1').text()).toBe('Heading the author typed')
    expect(pageHeadings()).toEqual([DOC.title])
  })
})
