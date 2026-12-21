import { describe, it, expect, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, RouterView } from 'vue-router'
import { createI18n } from 'vue-i18n'
import { VueQueryPlugin } from '@tanstack/vue-query'
import en from '../locale/en.json'

// A share link can stop working while a visitor still has its page in the same tab. Coming back to the link
// within the 30 s the app treats data as fresh must not show what was cached: the document is shown only once
// the server has answered again, and a refusal shows the not-found state. The production query client is
// used, with its cache settings; the HTTP client underneath is the stub.

const getDocument = vi.hoisted(() => vi.fn())
vi.mock('../api/document', () => ({ getDocument }))
vi.mock('../api/file', () => ({ getFileUrl: () => 'blob:stub' }))
vi.mock('../api/theme', () => ({ getTheme: vi.fn(() => Promise.resolve({})) }))
vi.mock('../theme/primary', () => ({ applyBrandPrimary: vi.fn() }))

import { queryClient } from '../queryClient'
import ShareView from './ShareView.vue'

const DOC = { id: 'doc-1', title: 'Quarterly report', create_date: 1700000000000, files: [], file_count: 0 }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function mountApp() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/share/:documentId/:shareId', component: ShareView, props: true },
      { path: '/login', component: defineComponent({ render: () => h('p', { class: 'elsewhere' }, 'elsewhere') }) },
    ],
  })
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  const wrapper = mount(defineComponent({ render: () => h(RouterView) }), {
    global: {
      plugins: [router, i18n, [VueQueryPlugin, { queryClient }]],
      stubs: {
        Skeleton: { template: '<div class="skeleton-stub" />' },
        ErrorState: { template: '<div class="error-stub" />' },
        FilePreviewDialog: { template: '<div />' },
      },
    },
  })
  return { router, wrapper }
}

afterEach(() => {
  queryClient.clear()
  getDocument.mockReset()
})

describe('the public share view asks the server again on every visit', () => {
  it('shows nothing cached while the second request is pending, and the refusal once it fails', async () => {
    const { router, wrapper } = await mountApp()
    getDocument.mockResolvedValueOnce({ data: DOC })
    await router.push('/share/doc-1/share-1')
    await flushPromises()
    expect(wrapper.find('h1').text()).toBe('Quarterly report')

    await router.push('/login')
    await flushPromises()
    expect(wrapper.find('.elsewhere').exists()).toBe(true)

    // The owner lets the link expire; the visitor comes back in the same tab a moment later.
    const second = deferred<unknown>()
    getDocument.mockReturnValueOnce(second.promise)
    await router.push('/share/doc-1/share-1')
    await flushPromises()
    expect(getDocument).toHaveBeenCalledTimes(2)
    expect(wrapper.find('h1').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('Quarterly report')
    expect(wrapper.find('.skeleton-stub').exists()).toBe(true)

    second.reject(Object.assign(new Error('Request failed with status code 404'), { response: { status: 404 } }))
    await flushPromises()
    expect(wrapper.find('.error-stub').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('Quarterly report')
  })

  it('shows the document again once the second request succeeds', async () => {
    const { router, wrapper } = await mountApp()
    getDocument.mockResolvedValueOnce({ data: DOC })
    await router.push('/share/doc-1/share-1')
    await flushPromises()
    await router.push('/login')
    await flushPromises()

    getDocument.mockResolvedValueOnce({ data: { ...DOC, title: 'Quarterly report, revised' } })
    await router.push('/share/doc-1/share-1')
    await flushPromises()
    expect(getDocument).toHaveBeenCalledTimes(2)
    expect(wrapper.find('h1').text()).toBe('Quarterly report, revised')
  })
})
