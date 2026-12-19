import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from './locale/en.json'

// A browser that blocks site data throws from the `localStorage` property itself, before any method is
// reached. The app is assembled for real here; only the HTTP client answers from `responses`.
const responses = vi.hoisted(() => new Map<string, unknown>())
const posted = vi.hoisted(() => [] as Array<{ url: string; body: string }>)
vi.mock('./api/client', () => {
  const answer = (url: string) =>
    responses.has(url) ? Promise.resolve({ data: responses.get(url) }) : new Promise(() => {})
  return {
    default: {
      get: answer,
      post: (url: string, body?: unknown) => {
        posted.push({ url, body: String(body ?? '') })
        return answer(url)
      },
      put: answer,
      delete: answer,
    },
  }
})

import { i18n, setLocale } from './i18n'
import router from './router'
import { useAuthStore } from './stores/auth'
import { useTagFilterStore } from './stores/tagFilter'
import { getStoredTheme } from './theme/presets'

vi.setConfig({ testTimeout: 20_000 })

const DOC_ID = '0b5d9a52-6c34-4a8e-9f0e-3d2a1c7b4e10'
const DOC = {
  id: DOC_ID,
  title: 'Quarterly invoice',
  language: 'eng',
  create_date: 0,
  update_date: 0,
  creator: 'alice',
  tags: [],
  files: [{ id: 'f1', name: 'scan.pdf', mimetype: 'application/pdf', size: 1, version: 0, create_date: 0 }],
  acls: [],
  inherited_acls: [],
  contributors: [],
  relations: [],
  metadata: [],
  shared: false,
  writable: true,
}
const ALICE = { anonymous: false, username: 'alice', base_functions: [], locale: 'de', dark_mode: true }

const originals = new Map<object, PropertyDescriptor | undefined>()
let wrapper: VueWrapper | undefined
let errors: unknown[]

beforeEach(() => {
  for (const target of new Set<object>([globalThis, window])) {
    originals.set(target, Object.getOwnPropertyDescriptor(target, 'localStorage'))
    Object.defineProperty(target, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Access is denied for this document.', 'SecurityError')
      },
    })
  }
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  errors = []
  posted.length = 0
  responses.clear()
  responses.set('/user', ALICE)
  setActivePinia(createPinia())
})

afterEach(async () => {
  for (const [target, descriptor] of originals) {
    if (descriptor) Object.defineProperty(target, 'localStorage', descriptor)
    else Reflect.deleteProperty(target, 'localStorage')
  }
  document.documentElement.classList.remove('dark-mode')
  await setLocale('en')
})

async function open(path: string) {
  await router.push(path)
  wrapper = mount(
    { template: '<router-view />' },
    {
      attachTo: document.body,
      global: {
        // Vue reports an error thrown in a watcher or a handler here instead of failing the mount.
        config: { errorHandler: (e) => void errors.push(e) },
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

describe('with every access to localStorage throwing', () => {
  it('gets past the script that runs before the app', () => {
    const page = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html')
    const script = page.querySelector('script:not([src])')!.textContent!
    expect(script).toContain('teedy-dark-mode')
    expect(() => new Function(script)()).not.toThrow()

    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'true' } })
    new Function(script)()
    expect(document.documentElement.classList.contains('dark-mode')).toBe(true)
  })

  it('signs in and still follows the language and theme of the account', async () => {
    responses.set('/user/login', {})
    const auth = useAuthStore()
    await auth.login('alice', 'secret', false)
    expect(auth.username).toBe('alice')
    expect(i18n.global.locale.value).toBe('de')
    expect(document.documentElement.classList.contains('dark-mode')).toBe(true)
  })

  it('hands out the identity provider address on sign-out and leaves the device defaults behind', async () => {
    const auth = useAuthStore()
    await auth.fetchCurrentUser()
    responses.set('/user/logout', { logout_url: 'https://idp.example/logout' })
    expect(await auth.logout()).toBe('https://idp.example/logout')
    expect(document.documentElement.classList.contains('dark-mode')).toBe(false)
    await vi.waitFor(() => expect(i18n.global.locale.value).toBe('en'))
  })

  it('uses the default theme', () => {
    expect(getStoredTheme()).toBe('Lara')
  })

  it('shows the document list in the old shell and lets the view be changed', async () => {
    responses.set('/document/list', { documents: [], total: 0 })
    await open('/document')
    expect(wrapper!.find('[data-shell]').attributes('data-shell')).toBe('old')
    expect(wrapper!.find('.doc-list-page').exists()).toBe(true)

    const filters = useTagFilterStore()
    filters.viewMode = 'facets'
    await nextTick()
    expect(filters.viewMode).toBe('facets')
    expect(errors).toEqual([])
  })

  it('opens a document from its address and lets its file view be changed', async () => {
    responses.set(`/document/${DOC_ID}`, DOC)
    await open(`/document/view/${DOC_ID}/content`)
    expect(wrapper!.find('.doc-content-view').text()).toContain('scan.pdf')

    const list = wrapper!.findAll('.file-view-toggle button').find((b) => b.text() === i18n.global.t('ui.file_view.list'))
    await list!.trigger('click')
    await flushPromises()
    expect(wrapper!.find('.file-data-table').exists()).toBe(true)
    expect(errors).toEqual([])
  })

  it('saves the dark mode choice to the account', async () => {
    responses.set('/document/list', { documents: [], total: 0 })
    await open('/document')
    await setLocale('en')
    posted.length = 0
    await wrapper!.find(`button[aria-label="${en.ui.dark_mode}"]`).trigger('click')
    expect(posted).toEqual([{ url: '/user', body: 'dark_mode=false' }])
    expect(errors).toEqual([])
  })
})
