import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { flushPromises } from '@vue/test-utils'

// The start of the app as main.ts does it: latch armed, router installed, what the latch caught
// replayed. Router, latch, auth store and axios client are the real ones; only the server's answer
// is given here.
vi.mock('../loadDocument', () => ({ loadDocument: vi.fn() }))
vi.mock('../i18n', () => ({ setLocale: vi.fn() }))

async function bootAt(hash: string) {
  vi.resetModules()
  window.history.replaceState(null, '', hash)
  const { armBootNavigationLatch } = await import('./bootNavigationLatch')
  const { default: api } = await import('../api/client')
  const { default: router } = await import('./index')
  const requested: string[] = []
  api.defaults.adapter = (config) => {
    requested.push(config.url ?? '')
    return Promise.reject({ config, response: { status: 401 } })
  }
  const replay = armBootNavigationLatch()
  createApp({ render: () => null }).use(createPinia()).use(router)
  await router.isReady()
  await replay(router)
  await flushPromises()
  expect(requested, 'the boot asked who is signed in and was refused').toContain('/user')
  return router.currentRoute.value.fullPath
}

describe('a 401 while the app starts', () => {
  beforeEach(() => window.history.replaceState(null, '', '#/'))

  it('keeps the query of the login address a sign-out loaded', async () => {
    expect(await bootAt('#/login?local=1')).toBe('/login?local=1')
    expect(window.location.hash).toBe('#/login?local=1')
  })

  it('still ends at the login screen from any other address', async () => {
    expect(await bootAt('#/tag')).toBe('/login')
  })
})
