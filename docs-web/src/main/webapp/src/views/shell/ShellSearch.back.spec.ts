import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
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
import ShellDocumentList from './documents/ShellDocumentList.vue'
import ShellSearch from './ShellSearch.vue'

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

it('asks for what the address says after leaving in the middle of typing and going back', async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/document', name: 'documents', component: ShellDocumentList },
      { path: '/document/add', name: 'document-add', component: { template: '<div />' } },
      { path: '/:rest(.*)', component: { template: '<div />' } },
    ],
  })
  await router.push('/document?search=invoice')
  const wrapper = mount(
    { components: { ShellSearch }, template: '<ShellSearch /><RouterView />' },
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
  expect(searches().at(-1)).toBe('invoice')

  vi.useFakeTimers()
  const field = wrapper.get<HTMLInputElement>('.shell-search input')
  await field.setValue('contract')
  await router.push('/document/add')
  await vi.advanceTimersByTimeAsync(1000)
  expect(router.currentRoute.value.name, 'the end of the pause leads nowhere').toBe('document-add')

  listDocuments.mockClear()
  router.back()
  await vi.advanceTimersByTimeAsync(1000)
  expect(router.currentRoute.value.fullPath).toBe('/document?search=invoice')
  expect(field.element.value).toBe('invoice')
  expect(searches().length).toBeGreaterThan(0)
  expect(new Set(searches())).toEqual(new Set(['invoice']))
})
