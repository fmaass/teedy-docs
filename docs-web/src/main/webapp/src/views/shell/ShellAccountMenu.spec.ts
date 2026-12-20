import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import Toast from 'primevue/toast'

const post = vi.hoisted(() => vi.fn())
vi.mock('../../api/client', () => ({ default: { post, get: vi.fn() } }))
// Only the browser's own navigation is replaced, which a test page cannot make.
const loadDocument = vi.hoisted(() => vi.fn())
vi.mock('../../loadDocument', () => ({ loadDocument }))
const leaveDocumentFor = vi.hoisted(() => vi.fn())
vi.mock('../../documentReplacement', async (original) => ({ ...(await original<object>()), leaveDocumentFor }))

import { i18n } from '../../i18n'
import { registerLeaveGuard } from '../../leaveQuestions'
import { useAuthStore } from '../../stores/auth'
import ShellAccountMenu from './ShellAccountMenu.vue'

const page = { template: '<div />' }
const calls = () => post.mock.calls.map(([url, body]) => (body ? `${url} ${body}` : url))

async function open(username = 'alice') {
  const auth = useAuthStore()
  auth.user = { anonymous: false, username, base_functions: [] } as unknown as typeof auth.user
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: page },
      { path: '/login', name: 'login', component: page },
      { path: '/settings/account', name: 'settings-account', component: page },
      { path: '/settings/apikeys', name: 'settings-api-keys', component: page },
    ],
  })
  await router.push('/')
  const wrapper = mount(
    { components: { ShellAccountMenu, Toast }, template: '<ShellAccountMenu @about="$emit(\'about\')" /><Toast />' },
    { attachTo: document.body, global: { plugins: [router, i18n, PrimeVue, ToastService], stubs: { transition: false } } },
  )
  await flushPromises()
  const button = wrapper.get<HTMLButtonElement>('button')
  await button.trigger('click')
  await flushPromises()
  return { wrapper, router, auth, button }
}

const entries = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')).map((entry) =>
    [entry.getAttribute('role'), entry.textContent!.trim(), entry.getAttribute('aria-checked')].filter(Boolean).join(' '),
  )
async function choose(name: string) {
  const entry = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]')).find(
    (item) => item.textContent!.trim() === name,
  )!
  entry.querySelector<HTMLElement>('a')!.click()
  await flushPromises()
}

beforeEach(() => {
  document.body.replaceChildren()
  document.documentElement.classList.remove('dark-mode')
  localStorage.clear()
  post.mockReset().mockResolvedValue({ data: {} })
  leaveDocumentFor.mockReset()
  setActivePinia(createPinia())
})

describe('the account menu', () => {
  it('names the account and lists its entries in order, with the appearance in force', async () => {
    const { button } = await open()
    expect(button.attributes('aria-label')).toBe('Account menu: alice')
    expect(button.attributes('aria-haspopup')).toBe('menu')
    expect(button.attributes('aria-expanded')).toBe('true')
    expect(entries()).toEqual([
      'menuitem User account',
      'menuitem API Keys',
      'menuitemradio Light false',
      'menuitemradio Dark false',
      'menuitemradio System true',
      'menuitem About',
      'menuitem Logout',
    ])
  })

  it('opens the account and the API keys, and asks for the About dialog', async () => {
    const { router, button, wrapper } = await open()
    await choose('User account')
    expect(router.currentRoute.value.name).toBe('settings-account')
    await button.trigger('click')
    await flushPromises()
    await choose('API Keys')
    expect(router.currentRoute.value.name).toBe('settings-api-keys')
    await button.trigger('click')
    await flushPromises()
    await choose('About')
    expect(wrapper.emitted('about')).toHaveLength(1)
  })

  it('switches the appearance and marks the choice', async () => {
    const { button } = await open()
    await choose('Dark')
    expect(document.documentElement.classList.contains('dark-mode')).toBe(true)
    expect(calls()).toEqual(['/user dark_mode=true'])
    await button.trigger('click')
    await flushPromises()
    expect(entries()).toContain('menuitemradio Dark true')
    expect(entries()).toContain('menuitemradio System false')
  })

  it('says so when the account did not get the choice', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    post.mockRejectedValue(new Error('offline'))
    await open()
    await choose('System')
    expect(document.querySelector('.p-toast')?.textContent).toContain('could not be stored for your account')
  })
})

describe('signing out', () => {
  it('ends the session and lands on the local login form', async () => {
    const { router, auth } = await open()
    await choose('Logout')
    expect(calls()).toEqual(['/user/logout'])
    expect(auth.user).toBeNull()
    expect(router.currentRoute.value.fullPath).toBe('/login?local=1')
    expect(leaveDocumentFor).not.toHaveBeenCalled()
  })

  it('leads to the warning when the server did not confirm the sign-out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    post.mockRejectedValue({ response: { status: 502 } })
    const { router, auth } = await open()
    await choose('Logout')
    expect(auth.user, 'what the account had on screen goes').toBeNull()
    expect(router.currentRoute.value.query).toEqual({ local: '1', signout: 'failed' })
  })

  it('goes to the identity provider when the session came from there', async () => {
    post.mockResolvedValue({ data: { logout_url: 'https://idp.example/end' } })
    const { router } = await open()
    await choose('Logout')
    expect(leaveDocumentFor).toHaveBeenCalledWith('https://idp.example/end')
    expect(router.currentRoute.value.fullPath).toBe('/')
  })

  it('asks about unsaved work first, and stays signed in when the answer is no', async () => {
    const confirmLeave = vi.fn().mockResolvedValue(false)
    const unregister = registerLeaveGuard({ confirmLeave, onSessionExpired: () => {} })
    const { auth, button } = await open()
    await choose('Logout')
    expect(confirmLeave).toHaveBeenCalledTimes(1)
    expect(calls()).toEqual([])
    expect(auth.isAnonymous).toBe(false)

    confirmLeave.mockResolvedValue(true)
    await button.trigger('click')
    await flushPromises()
    await choose('Logout')
    expect(calls()).toEqual(['/user/logout'])
    unregister()
  })

  it('lets the choices just made reach the account before the session ends', async () => {
    const answers: (() => void)[] = []
    post.mockImplementation(
      (url: string) =>
        new Promise((resolve) => (url === '/user' ? answers.push(() => resolve({ data: {} })) : resolve({ data: {} }))),
    )
    const { button, router } = await open()
    for (const name of ['Dark', 'System', 'Logout']) {
      if (name !== 'Dark') await button.trigger('click')
      await flushPromises()
      await choose(name)
    }
    expect(calls()).toEqual(['/user dark_mode=true'])
    answers.shift()!()
    await flushPromises()
    expect(calls()).toEqual(['/user dark_mode=true', '/user dark_mode='])
    answers.shift()!()
    await flushPromises()
    expect(calls()).toEqual(['/user dark_mode=true', '/user dark_mode=', '/user/logout'])
    expect(router.currentRoute.value.name).toBe('login')
  })

  it('does not wait for long, and then sends nothing more for the account that has left', async () => {
    let answer!: () => void
    post.mockImplementation(
      (url: string) =>
        new Promise((resolve) => (url === '/user' ? (answer = () => resolve({ data: {} })) : resolve({ data: {} }))),
    )
    const { button, auth } = await open()
    await choose('Dark')
    await button.trigger('click')
    await flushPromises()
    await choose('System')
    await button.trigger('click')
    await flushPromises()
    vi.useFakeTimers()
    try {
      await choose('Logout')
      await vi.advanceTimersByTimeAsync(1900)
      expect(calls()).toEqual(['/user dark_mode=true'])
      await vi.advanceTimersByTimeAsync(200)
      expect(calls()).toEqual(['/user dark_mode=true', '/user/logout'])
    } finally {
      vi.useRealTimers()
    }
    // Somebody else signs in, and only now the request that hung gets its answer.
    auth.user = { anonymous: false, username: 'bob', base_functions: [] } as unknown as typeof auth.user
    answer()
    await flushPromises()
    expect(calls()).toEqual(['/user dark_mode=true', '/user/logout'])
  })
})
