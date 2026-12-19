import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, type Ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import PrimeVue from 'primevue/config'
import ConfirmationService from 'primevue/confirmationservice'
import ConfirmDialog from 'primevue/confirmdialog'
import { i18n } from '../i18n'
import { useAuthStore } from '../stores/auth'
import { confirmSignOut, isSessionExpired, reportSessionExpired } from '../leaveQuestions'
import { useLeaveGuard } from './useLeaveGuard'

// A page that has nothing to do with documents. The document form's own behaviour, with the real
// routes, is covered in DocumentEdit.leave.spec.ts.
let limit: Ref<number>
let guard: ReturnType<typeof useLeaveGuard>
const onLeave = vi.fn()

const Page = defineComponent(() => {
  limit = ref(10)
  guard = useLeaveGuard({ values: () => ({ limit: limit.value }), onLeave })
  return () => h('p', 'page')
})

function build() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'page', component: Page },
      { path: '/other', name: 'other', component: { render: () => h('p', 'other') } },
    ],
  })
}
let router: ReturnType<typeof build>

const questions = () => document.querySelectorAll('[role="alertdialog"]').length
const click = async (button: 'accept' | 'reject') => {
  document.querySelector<HTMLElement>(`.p-confirmdialog-${button}-button`)!.click()
  await flushPromises()
}

beforeEach(async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useAuthStore().user = { anonymous: false, username: 'alice' } as never
  onLeave.mockReset()
  router = build()
  await router.push('/')
  mount(
    { render: () => [h(ConfirmDialog), h(RouterView)] },
    { attachTo: document.body, global: { plugins: [pinia, i18n, router, PrimeVue, ConfirmationService] } },
  )
  await flushPromises()
})

afterEach(() => vi.restoreAllMocks())

describe('useLeaveGuard on any page', () => {
  it('asks about a changed value and not about a saved one', async () => {
    limit.value = 20
    void router.push('/other')
    await flushPromises()
    expect(questions()).toBe(1)
    await click('reject')
    expect(router.currentRoute.value.name).toBe('page')
    expect(onLeave).not.toHaveBeenCalled()

    guard.setSaved({ limit: 20 })
    await router.push('/other')
    expect(router.currentRoute.value.name).toBe('other')
  })

  it('the safe answer has the focus, so that a bare Enter discards nothing', async () => {
    limit.value = 20
    void router.push('/other')
    await flushPromises()
    expect(document.querySelector('.p-confirmdialog-reject-button')!.hasAttribute('autofocus')).toBe(true)
    expect(document.querySelector('.p-confirmdialog-accept-button')!.hasAttribute('autofocus')).toBe(false)
  })

  it('reaches a sign-out from outside, once, and stops what runs only when it goes ahead', async () => {
    expect(await confirmSignOut(), 'nothing to lose').toBe(true)
    onLeave.mockReset()
    limit.value = 20
    const first = confirmSignOut()
    await flushPromises()
    expect(await confirmSignOut(), 'a repeated click').toBe(false)
    await click('reject')
    expect(await first).toBe(false)
    expect(onLeave).not.toHaveBeenCalled()
    const second = confirmSignOut()
    await flushPromises()
    await click('accept')
    expect(await second).toBe(true)
    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  it('is no longer asked once the page is gone', async () => {
    limit.value = 20
    void router.push('/other')
    await flushPromises()
    await click('accept')
    expect(router.currentRoute.value.name).toBe('other')
    expect(await confirmSignOut()).toBe(true)
  })

  it('protects a page opened after an expired session again', async () => {
    limit.value = 20
    reportSessionExpired()
    await router.push('/other')
    expect(router.currentRoute.value.name, 'not held up').toBe('other')
    expect(isSessionExpired()).toBe(true)

    await router.push('/')
    limit.value = 20
    void router.push('/other')
    await flushPromises()
    expect(questions()).toBe(1)
    expect(router.currentRoute.value.name).toBe('page')
  })

  it('takes the dialog back when another confirmation replaced it', async () => {
    limit.value = 20
    const asked = confirmSignOut()
    await flushPromises()
    // PrimeVue closes the one dialog there is without telling whoever opened it.
    const { default: bus } = await import('primevue/confirmationeventbus')
    bus.emit('close', undefined as never)
    await flushPromises()
    expect(questions()).toBe(0)
    void router.push('/other')
    await flushPromises()
    expect(questions()).toBe(1)
    await click('reject')
    expect(await asked).toBe(false)
  })
})
