import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ConfirmationService from 'primevue/confirmationservice'
import ToastService from 'primevue/toastservice'

const listDocuments = vi.hoisted(() => vi.fn())
vi.mock('../../api/document', async (original) => ({ ...(await original<object>()), listDocuments }))
vi.mock('../../api/client', () => ({ default: { get: async () => ({ data: {} }), post: async () => ({ data: {} }) } }))
vi.mock('../../api/tag', async (original) => ({
  ...(await original<object>()),
  listTags: async () => ({ data: { tags: [] } }),
  getTagStats: async () => ({ data: { stats: {}, subtree_stats: {} } }),
  getTagFacets: async () => ({ data: { facets: {}, subtree_facets: {}, total: 0 } }),
}))

import { i18n } from '../../i18n'
import { useAuthStore } from '../../stores/auth'
import { pageShell } from '../../shellPreference'
import DocumentList from '../document/DocumentList.vue'
import ShellDocumentList from './documents/ShellDocumentList.vue'
import ShellNavigation from './ShellNavigation.vue'
import ShellSearch from './ShellSearch.vue'

// The top bar and the panel around the real document list: what is asked of the server, and what the address says.

const searches = () => listDocuments.mock.calls.map(([params]) => (params as { search?: string }).search)

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('teedy-shell', 'new')
  setActivePinia(createPinia())
  listDocuments.mockReset().mockResolvedValue({ data: { documents: [], total: 0 } })
})
afterEach(() => {
  vi.useRealTimers()
})

async function open() {
  const auth = useAuthStore()
  auth.user = { anonymous: false, username: 'alice', base_functions: [] } as unknown as typeof auth.user
  const router = createRouter({
    // The store tells the list's own changes from others by the entries of the browser's history.
    history: createWebHashHistory(),
    routes: [
      { path: '/document', name: 'documents', component: pageShell() === 'new' ? ShellDocumentList : DocumentList },
      { path: '/document/add', name: 'document-add', component: { template: '<div />' } },
      // Where the other links of the panel lead.
      ...['tags', 'document-trash', 'history', 'settings-hub'].map((name) => ({
        path: `/${name}`,
        name,
        component: { template: '<div />' },
      })),
    ],
  })
  await router.push('/document?search=invoice')
  const wrapper = mount(
    { components: { ShellNavigation, ShellSearch }, template: '<ShellSearch /><ShellNavigation /><RouterView />' },
    {
      attachTo: document.body,
      global: {
        plugins: [
          router,
          i18n,
          PrimeVue,
          ConfirmationService,
          ToastService,
          // Nothing from the first visit may answer for the second one.
          [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } }) }],
        ],
        stubs: { DocumentTable: true },
        directives: { tooltip: {} },
      },
    },
  )
  await flushPromises()
  expect(searches()).toEqual(['invoice'])
  listDocuments.mockClear()
  vi.useFakeTimers()
  return { router, wrapper }
}

const BAR = '.shell-search input'
const LIST = '.doc-list-page .search-input'

async function enterInBar(wrapper: VueWrapper) {
  await wrapper.get(BAR).setValue('contract')
  await wrapper.get('.shell-search').trigger('submit')
}
async function enterInList(wrapper: VueWrapper) {
  await wrapper.get(LIST).setValue('contract')
  await wrapper.get(LIST).trigger('keydown', { key: 'Enter' })
}
/** The cross the browser draws into a search field: it empties the field and reports a search. */
async function clearInBar(wrapper: VueWrapper) {
  await wrapper.get(BAR).setValue('')
  await wrapper.get(BAR).trigger('search')
}

describe.each([
  ['Enter in the bar', enterInBar, 'contract', '/document?search=contract'],
  ['Enter in the field of the list', enterInList, 'contract', '/document?search=contract'],
  ['the cross in the bar', clearInBar, undefined, '/document'],
])('%s', (_way, confirm, search, address) => {
  it('searches at once, and only once', async () => {
    const { router, wrapper } = await open()
    await confirm(wrapper)
    await vi.advanceTimersByTimeAsync(50)
    expect(searches()).toEqual([search])
    expect(router.currentRoute.value.fullPath).toBe(address)
    await vi.advanceTimersByTimeAsync(1000)
    expect(searches()).toEqual([search])
  })

  it('keeps what is typed right after it', async () => {
    const { router, wrapper } = await open()
    const field = wrapper.get<HTMLInputElement>(BAR)
    await confirm(wrapper)
    await field.setValue('contracts')
    await vi.advanceTimersByTimeAsync(200)
    expect(field.element.value).toBe('contracts')
    expect(searches()).toEqual([search])
    await vi.advanceTimersByTimeAsync(1000)
    expect(field.element.value).toBe('contracts')
    expect(searches()).toEqual([search, 'contracts'])
    expect(router.currentRoute.value.fullPath).toBe('/document?search=contracts')
  })

  it('is kept when the list is left at once', async () => {
    const { router, wrapper } = await open()
    await confirm(wrapper)
    await router.push('/document/add')
    await vi.advanceTimersByTimeAsync(1000)
    expect(router.currentRoute.value.name).toBe('document-add')

    listDocuments.mockClear()
    const documents = wrapper.findAll('.shell-navigation a').find((link) => link.text() === 'Documents')!
    await documents.trigger('click')
    await vi.advanceTimersByTimeAsync(1000)
    expect(router.currentRoute.value.fullPath).toBe(address)
    expect(wrapper.get<HTMLInputElement>(BAR).element.value).toBe(search ?? '')
    expect(searches()).toEqual([search])
  })
})

it('leaves Enter in the field of the list without effect in the old shell', async () => {
  localStorage.removeItem('teedy-shell')
  const { wrapper } = await open()
  await enterInList(wrapper)
  await vi.advanceTimersByTimeAsync(250)
  expect(searches()).toEqual([])
  await vi.advanceTimersByTimeAsync(100)
  expect(searches()).toEqual(['contract'])
})

it('does not take the Enter that ends a composition for a search', async () => {
  const { wrapper } = await open()
  await wrapper.get(LIST).setValue('contract')
  await wrapper.get(LIST).trigger('keydown', { key: 'Enter', isComposing: true })
  await vi.advanceTimersByTimeAsync(250)
  expect(searches()).toEqual([])
})
