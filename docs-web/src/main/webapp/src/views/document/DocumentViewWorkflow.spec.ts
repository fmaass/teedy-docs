import { describe, it, expect, beforeAll, vi } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { createRouter, createMemoryHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'
import { tagCountKeys } from '../../api/queryKeys'
import { DocumentKey } from './documentKey'

vi.mock('../../api/route', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/route')>()
  return {
    ...actual,
    getRoutes: vi.fn(() => Promise.resolve({ data: { routes: [] } })),
    startRoute: vi.fn(),
    cancelRoute: vi.fn(),
    validateRoute: vi.fn(() => Promise.resolve({ data: { readable: true } })),
  }
})
vi.mock('../../api/routeModel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/routeModel')>()
  return { ...actual, listRouteModels: vi.fn(() => Promise.resolve({ data: { routemodels: [] } })) }
})

vi.mock('../../api/tag', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/tag')>()),
  listTags: () => Promise.resolve({ data: { tags: [] } }),
}))

import { useTagFilterStore } from '../../stores/tagFilter'
import DocumentViewWorkflow from './DocumentViewWorkflow.vue'

// The comment Textarea auto-resizes through ResizeObserver, which jsdom lacks.
beforeAll(() => {
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
})
import { validateRoute } from '../../api/route'

// TEEDY-237: a route transition can run ADD_TAG / REMOVE_TAG actions on the document, so a
// completed transition changes the tag counts the tree, subtree and facets show.
describe('DocumentViewWorkflow — a transition stales every cached tag count (TEEDY-237)', () => {
  it('invalidates tagCountKeys after a transition completes the route', async () => {
    const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
    const doc = ref({
      id: 'doc-1',
      title: 'Invoice',
      writable: true,
      route_step: { id: 'step-1', name: 'Check', type: 'VALIDATE', transitionable: true },
    })
    const wrapper = mount(DocumentViewWorkflow, {
      global: {
        plugins: [i18n, router, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
        provide: { [DocumentKey as symbol]: doc },
      },
    })
    await flushPromises()
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')

    await (wrapper.vm as unknown as { submit: (t: string) => Promise<void> }).submit('VALIDATED')
    await flushPromises()

    expect(vi.mocked(validateRoute)).toHaveBeenCalledWith('doc-1', 'VALIDATED', 'step-1', undefined)
    for (const key of tagCountKeys) expect(invalidate).toHaveBeenCalledWith({ queryKey: key })
  })
})

describe('DocumentViewWorkflow — a step that ends the access to the document', () => {
  it.each([
    ['new', '/document?search=invoice'],
    ['old', '/document'],
  ])('in the %s shell leads to %s', async (shell, expected) => {
    localStorage.setItem('teedy-shell', shell)
    try {
      setActivePinia(createPinia())
      vi.mocked(validateRoute).mockResolvedValueOnce({ data: { readable: false } } as never)
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [
          { path: '/', component: { template: '<div />' } },
          { path: '/document', name: 'documents', component: { template: '<div />' } },
        ],
      })
      await router.push('/')
      const doc = ref({
        id: 'doc-1',
        title: 'Invoice',
        writable: true,
        route_step: { id: 'step-1', name: 'Check', type: 'VALIDATE', transitionable: true },
      })
      const wrapper = mount(DocumentViewWorkflow, {
        global: {
          plugins: [
            createI18n({ legacy: false, locale: 'en', messages: { en } }),
            router, PrimeVue, ToastService, ConfirmationService,
            [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
          ],
          provide: { [DocumentKey as symbol]: doc },
        },
      })
      await flushPromises()
      wrapper.vm.$.appContext.app.runWithContext(() => useTagFilterStore()).debouncedText = 'invoice'
      await (wrapper.vm as unknown as { submit: (t: string) => Promise<void> }).submit('VALIDATED')
      await flushPromises()
      expect(router.currentRoute.value.fullPath).toBe(expected)
    } finally {
      localStorage.removeItem('teedy-shell')
    }
  })
})
