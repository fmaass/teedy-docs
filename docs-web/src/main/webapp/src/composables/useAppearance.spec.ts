import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'

const post = vi.hoisted(() => vi.fn())
vi.mock('../api/client', () => ({ default: { post, get: vi.fn() } }))

import { useAppearance } from './useAppearance'
import { useAuthStore } from '../stores/auth'

const KEY = 'teedy-dark-mode'
const isDark = () => document.documentElement.classList.contains('dark-mode')
const sent = () => post.mock.calls.map(([url, body]) => `${url} ${body}`)

/** The operating system's side: what it prefers, and who listens for a change. */
const system = {
  dark: false,
  listeners: new Set<(event: { matches: boolean }) => void>(),
  turn(dark: boolean) {
    this.dark = dark
    this.listeners.forEach((listener) => listener({ matches: dark }))
  },
}

function signIn(dark_mode?: boolean, username = 'alice') {
  const auth = useAuthStore()
  auth.user = { anonymous: false, username, dark_mode } as unknown as typeof auth.user
  return auth
}

function open() {
  let appearance!: ReturnType<typeof useAppearance>
  const wrapper = mount({
    setup() {
      appearance = useAppearance()
      return () => null
    },
  })
  return { ...appearance, close: () => wrapper.unmount() }
}

beforeEach(() => {
  localStorage.clear()
  document.documentElement.classList.remove('dark-mode')
  post.mockReset().mockResolvedValue({ data: {} })
  system.dark = false
  system.listeners.clear()
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query === '(prefers-color-scheme: dark)' && system.dark
    },
    addEventListener: (_: string, listener: never) => system.listeners.add(listener),
    removeEventListener: (_: string, listener: never) => system.listeners.delete(listener),
  })) as unknown as typeof window.matchMedia
  setActivePinia(createPinia())
})

describe('useAppearance', () => {
  it.each([
    // device, account, system → appearance, dark on screen
    ['true', false, false, 'dark', true],
    ['false', true, true, 'light', false],
    [null, true, false, 'dark', true],
    [null, false, true, 'light', false],
    [null, undefined, true, 'system', true],
    [null, undefined, false, 'system', false],
  ] as const)('device %s, account %s, system dark %s: %s', (device, account, dark, appearance, shown) => {
    if (device !== null) localStorage.setItem(KEY, device)
    system.dark = dark
    signIn(account)
    const opened = open()
    expect(opened.appearance.value).toBe(appearance)
    expect(isDark()).toBe(shown)
    expect(localStorage.getItem(KEY)).toBe(device)
    expect(sent()).toEqual([])
  })

  it('follows the system while it runs, and only without an explicit choice', async () => {
    signIn()
    const { choose } = open()
    system.turn(true)
    await flushPromises()
    expect(isDark()).toBe(true)
    expect(localStorage.getItem(KEY), 'what the system prefers is not a choice').toBeNull()

    await choose('light')
    expect(isDark()).toBe(false)
    system.turn(false)
    system.turn(true)
    await flushPromises()
    expect(isDark()).toBe(false)
  })

  it('stores light and dark on the device and for the account', async () => {
    const auth = signIn()
    const { choose, appearance } = open()
    expect(await choose('dark')).toBe(true)
    expect([isDark(), localStorage.getItem(KEY), appearance.value]).toEqual([true, 'true', 'dark'])
    expect(await choose('light')).toBe(true)
    expect([isDark(), localStorage.getItem(KEY), appearance.value]).toEqual([false, 'false', 'light'])
    expect(sent()).toEqual(['/user dark_mode=true', '/user dark_mode=false'])
    expect(auth.user?.dark_mode).toBe(false)
  })

  it('clears the device and the account for the system appearance', async () => {
    localStorage.setItem(KEY, 'false')
    system.dark = true
    const auth = signIn(false)
    const { choose, appearance } = open()
    expect(await choose('system')).toBe(true)
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(sent()).toEqual(['/user dark_mode='])
    expect(auth.user?.dark_mode, 'the old account value must not come back').toBeUndefined()
    expect([appearance.value, isDark()]).toEqual(['system', true])
  })

  it('keeps the choice of a guest on the device', async () => {
    signIn(undefined, 'guest')
    const { choose } = open()
    expect(await choose('dark')).toBe(true)
    expect(localStorage.getItem(KEY)).toBe('true')
    expect(await choose('system')).toBe(true)
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(post).not.toHaveBeenCalled()
  })

  it('reports a choice the account did not get, and still shows it', async () => {
    post.mockRejectedValue(new Error('offline'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    signIn(true)
    const { choose } = open()
    expect(await choose('system')).toBe(false)
    expect(isDark()).toBe(false)
    post.mockResolvedValue({ data: {} })
    expect(await choose('dark'), 'a failure does not block the next choice').toBe(true)
  })

  it('sends quick choices one after the other, so that the last one stays', async () => {
    const answers: (() => void)[] = []
    post.mockImplementation(() => new Promise((resolve) => answers.push(() => resolve({ data: {} }))))
    signIn()
    const { choose } = open()
    const first = choose('dark')
    const second = choose('system')
    await flushPromises()
    expect(sent()).toEqual(['/user dark_mode=true'])
    answers.shift()!()
    await first
    await flushPromises()
    expect(sent()).toEqual(['/user dark_mode=true', '/user dark_mode='])
    answers.shift()!()
    expect(await second).toBe(true)
  })

  it('gives the page back the way the public screens show it', () => {
    system.dark = true
    signIn()
    const following = open()
    expect(isDark()).toBe(true)
    following.close()
    expect(isDark(), 'they do not follow the system').toBe(false)
    expect(system.listeners.size).toBe(0)

    signIn(true)
    const fromAccount = open()
    fromAccount.close()
    expect(isDark(), 'they do follow the account').toBe(true)
  })

  it('leaves the appearance alone once the session has ended', async () => {
    system.dark = true
    const auth = signIn()
    open()
    // What the sign-out does: the account goes, and the device's own choice is restored.
    auth.user = { anonymous: true } as unknown as typeof auth.user
    document.documentElement.classList.remove('dark-mode')
    system.turn(false)
    system.turn(true)
    await flushPromises()
    expect(isDark()).toBe(false)
  })
})
