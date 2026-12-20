import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import Toast from 'primevue/toast'
import en from '../../locale/en.json'
import type { UserInfo } from '../../api/user'

const http = vi.hoisted(() => ({
  get: vi.fn((_url: string) => Promise.resolve({ data: {} })),
  post: vi.fn((_url: string) => Promise.resolve({ data: {} })),
  put: vi.fn(),
  delete: vi.fn(),
}))
vi.mock('../../api/client', () => ({ default: http }))
// The browser's own reload is the only step that cannot run here.
const loadDocument = vi.hoisted(() => vi.fn())
vi.mock('../../loadDocument', () => ({ loadDocument }))
vi.mock('../../composables/useConfirmDanger', () => ({ useConfirmDanger: () => ({ confirmDanger: vi.fn() }) }))

import SettingsAccount from './SettingsAccount.vue'
import { useAuthStore } from '../../stores/auth'

const KEY = 'teedy-shell'
const ADDRESS = '#/settings/account?from=hub'

let wrapper: VueWrapper

async function open() {
  setActivePinia(createPinia())
  useAuthStore().user = { anonymous: false, username: 'alice', base_functions: [] } as unknown as UserInfo
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  wrapper = mount(
    { components: { SettingsAccount, Toast }, template: '<Toast /><SettingsAccount />' },
    { attachTo: document.body, global: { plugins: [i18n, PrimeVue, ToastService, ConfirmationService] } },
  )
  await flushPromises()
  http.get.mockClear()
  http.post.mockClear()
}

const toggle = () => wrapper.get<HTMLInputElement>('#account-new-shell')
const isOn = () => toggle().element.checked && toggle().attributes('aria-checked') === 'true'

async function flip() {
  await toggle().setValue(!toggle().element.checked)
  await flushPromises()
}

beforeEach(() => {
  localStorage.clear()
  loadDocument.mockClear()
  window.location.hash = ADDRESS
  // One document is replaced once. This is how the app itself learns that the page is in use again.
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
})
afterEach(() => vi.restoreAllMocks())

describe('SettingsAccount — interface switch', () => {
  it('sits outside the password form and says that it is a preview for this browser', async () => {
    await open()
    expect(toggle().element.closest('form')).toBeNull()
    expect(wrapper.get('label[for="account-new-shell"]').text()).toContain('preview')
    const hint = wrapper.get(`#${toggle().attributes('aria-describedby')}`)
    expect(hint.text()).toContain('this browser only')
    expect(isOn()).toBe(false)
  })

  it('stores the new shell, then loads the same address again, and tells the server nothing', async () => {
    await open()
    let storedAtLoad: string | null = null
    loadDocument.mockImplementationOnce(() => void (storedAtLoad = localStorage.getItem(KEY)))
    await flip()
    expect(storedAtLoad).toBe('new')
    expect(localStorage.getItem(KEY)).toBe('new')
    expect(loadDocument.mock.calls).toEqual([[ADDRESS]])
    expect(http.get).not.toHaveBeenCalled()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('removes the key when switching back', async () => {
    localStorage.setItem(KEY, 'new')
    await open()
    expect(isOn()).toBe(true)
    await flip()
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(loadDocument.mock.calls).toEqual([[ADDRESS]])
  })

  it('is refused while a sign-out waits for its answer, which then still arrives', async () => {
    await open()
    let answer!: (response: { data: object }) => void
    http.post.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    const signedOut = useAuthStore().logout()

    await flip()
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(loadDocument).not.toHaveBeenCalled()
    expect(isOn()).toBe(false)

    answer({ data: { logout_url: 'https://idp.example/logout' } })
    expect(await signedOut).toBe('https://idp.example/logout')
  })

  it('is refused once the page is already on its way out', async () => {
    await open()
    await flip()
    await flip()
    expect(localStorage.getItem(KEY)).toBe('new')
    expect(isOn()).toBe(true)
    expect(loadDocument).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['on', null, 'setItem' as const],
    ['off', 'new', 'removeItem' as const],
  ])('keeps the page and says so when switching %s cannot be saved', async (_, stored, method) => {
    if (stored) localStorage.setItem(KEY, stored)
    await open()
    const before = isOn()
    vi.spyOn(localStorage, method).mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    await flip()
    expect(loadDocument).not.toHaveBeenCalled()
    expect(localStorage.getItem(KEY)).toBe(stored)
    expect(isOn()).toBe(before)
    expect(document.body.textContent).toContain(en.ui.account.new_shell_failed)
  })

  it('survives a sign-out', async () => {
    localStorage.setItem(KEY, 'new')
    await open()
    await useAuthStore().logout()
    expect(localStorage.getItem(KEY)).toBe('new')
  })
})
