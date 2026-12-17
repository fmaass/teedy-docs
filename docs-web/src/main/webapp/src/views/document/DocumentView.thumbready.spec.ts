import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createRouter, createMemoryHistory } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'
import { resetThumbnailGenerations } from '../../api/file'
import { resetThumbnailWatch } from '../../api/thumbnailReadiness'
import { useAuthStore } from '../../stores/auth'
import client from '../../api/client'
import { POLL_INTERVAL_MS } from '../../utils/fileProcessing'

// #343 — the cover of a document whose thumbnail is still being generated was first fetched as
// the server's stand-in and kept forever, because the URL never changed. Real file.ts and the real
// thumbnail watch run here; only the network is stubbed, so the cover's src is what a browser
// would ask for. The detail reports the file processing; /file/list reports it done on demand.
const net = vi.hoisted(() => ({ processing: true }))
vi.mock('../../api/client', () => ({
  default: {
    get: vi.fn((path: string) =>
      path === '/file/list'
        ? Promise.resolve({ data: { files: [{ id: 'f1', processing: net.processing }] } })
        : Promise.resolve({ data: {} }),
    ),
  },
}))

const detail = vi.hoisted(() => ({ hold: null as null | Promise<void> }))
vi.mock('../../api/document', () => ({
  getDocument: vi.fn(async () => {
    if (detail.hold) await detail.hold
    return {
      data: {
        id: 'doc1',
        title: 'Fresh upload',
        description: '',
        create_date: 1700000000000,
        update_date: 1700000000000,
        language: 'eng',
        creator: 'admin',
        file_id: 'f1',
        file_count: 1,
        tags: [],
        shared: false,
        writable: true,
        files: [{ id: 'f1', name: 'wide.png', mimetype: 'image/png', size: 1, version: 0, create_date: 0, creator: 'admin', processing: true }],
      },
    }
  }),
  deleteDocument: vi.fn(),
  duplicateDocument: vi.fn(),
}))
vi.mock('../../api/user', () => ({
  getCurrentUser: vi.fn(() => Promise.resolve({ data: { anonymous: false, username: 'alice' } })),
  login: vi.fn(),
  logout: vi.fn(() => Promise.resolve({ data: {} })),
}))
vi.mock('../../i18n', () => ({ setLocale: vi.fn() }))
vi.mock('../../api/access', () => ({
  getDocumentAccessCounts: vi.fn(() => Promise.resolve({ data: { count: 0, files: [] } })),
}))
vi.mock('../../api/tag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/tag')>()
  return {
    ...actual,
    listTags: vi.fn(() => Promise.resolve({ data: { tags: [] } })),
    getTagStats: vi.fn(() => Promise.resolve({ data: { stats: {} } })),
    getTagFacets: vi.fn(() => Promise.resolve({ data: { facets: {}, total: 0 } })),
    getTagCoOccurrence: vi.fn(() => Promise.resolve({ data: { pairs: [] } })),
  }
})

beforeAll(() => {
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
})

import DocumentView from './DocumentView.vue'

beforeEach(() => {
  // Only the timer the poll waits on is faked; flushPromises keeps its real setImmediate.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  net.processing = true
  detail.hold = null
  vi.mocked(client.get).mockClear()
  resetThumbnailWatch()
  resetThumbnailGenerations()
  setActivePinia(createPinia())
})

afterEach(() => {
  resetThumbnailWatch()
  vi.useRealTimers()
})

async function mountView() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/document', name: 'documents', component: { template: '<div />' } },
      { path: '/document/view/:id', name: 'document-view-content', component: { template: '<div />' } },
    ],
  })
  router.push('/document/view/doc1')
  await router.isReady()
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = mount(DocumentView, {
    props: { id: 'doc1' },
    global: {
      plugins: [i18n, router, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
      stubs: { RouterView: true },
    },
  })
  await flushPromises()
  return wrapper
}

describe('DocumentView — cover of a thumbnail generated late (#343)', () => {
  it('asks for the cover again once the file has finished processing', async () => {
    const wrapper = await mountView()
    const coverSrc = () => wrapper.find('.doc-header-thumb img').attributes('src')
    expect(coverSrc()).toBe('api/file/f1/data?size=thumb')

    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    await flushPromises()
    expect(coverSrc(), 'still processing: the cover keeps its URL').toBe('api/file/f1/data?size=thumb')

    net.processing = false
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    await flushPromises()
    expect(coverSrc(), 'a new URL, so the real raster replaces the stand-in').toBe('api/file/f1/data?size=thumb&g=1')
  })

  // Review round 1, finding 1: a detail answer that was requested before logout must not start a
  // watch for the next session.
  it('a document detail still in flight at logout does not start a watch when it arrives', async () => {
    await useAuthStore().fetchCurrentUser()
    let release: () => void = () => {}
    detail.hold = new Promise<void>((resolve) => (release = resolve))
    await mountView()
    await useAuthStore().logout()
    release()
    await flushPromises()
    await vi.advanceTimersByTimeAsync(5 * POLL_INTERVAL_MS)
    await flushPromises()
    const polls = vi.mocked(client.get).mock.calls.filter((c) => c[0] === '/file/list')
    expect(polls.length, 'no poll for the previous session’s document').toBe(0)
  })
})
