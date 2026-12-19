import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

// Which account confirmations replace the running document. Only the network and the browser's own
// document load are stubbed.
const loadDocument = vi.hoisted(() => vi.fn())
vi.mock('../loadDocument', () => ({ loadDocument }))
vi.mock('../api/user', () => ({ getCurrentUser: vi.fn(), login: vi.fn(), logout: vi.fn() }))
vi.mock('../i18n', () => ({ setLocale: vi.fn() }))

import { getCurrentUser, login as apiLogin, logout as apiLogout } from '../api/user'
import { onSessionReset } from '../sessionReset'
import { useAuthStore } from './auth'

type UserResponse = Awaited<ReturnType<typeof getCurrentUser>>
const asUser = (username: string) =>
  ({ data: { anonymous: false, username, base_functions: [], groups: [] } }) as unknown as UserResponse
const nobody = { data: { anonymous: true } } as unknown as UserResponse

async function confirm(answer: UserResponse) {
  vi.mocked(getCurrentUser).mockResolvedValue(answer)
  await useAuthStore().fetchCurrentUser()
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  window.location.hash = '#/settings/account'
  vi.mocked(apiLogin).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogin>>)
  vi.mocked(apiLogout).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogout>>)
})

afterEach(() => vi.useRealTimers())

describe('document replacement on an account confirmation', () => {
  it('a different account replaces the document once, after the previous state was dropped', async () => {
    const order: string[] = []
    loadDocument.mockImplementation((href: string) => order.push(`load ${href}`))
    await confirm(asUser('alice'))
    const unregister = onSessionReset(() => order.push('reset'))
    await confirm(asUser('bob'))
    expect(order).toEqual(['reset', 'load #/settings/account'])
    await confirm(asUser('carol'))
    unregister()
    expect(loadDocument).toHaveBeenCalledTimes(1)
  })

  it('a different account is recognised across an expired session and across a sign-out', async () => {
    await confirm(asUser('alice'))
    await confirm(nobody)
    expect(loadDocument).not.toHaveBeenCalled()
    await useAuthStore().logout()
    await confirm(asUser('bob'))
    expect(loadDocument).toHaveBeenCalledTimes(1)
  })

  it('an account that signed in on the login screen is not loaded back onto it', async () => {
    window.location.hash = '#/login?local=1'
    await confirm(asUser('alice'))
    vi.mocked(getCurrentUser).mockResolvedValue(asUser('bob'))
    await useAuthStore().login('bob', 'pw', false)
    expect(loadDocument.mock.calls).toEqual([['#/']])
  })

  it('an address that merely contains the login path is kept', async () => {
    window.location.hash = '#/document?search=#/login'
    await confirm(asUser('alice'))
    await confirm(asUser('bob'))
    expect(loadDocument.mock.calls).toEqual([['#/document?search=#/login']])
  })

  it('the first account of a document never replaces it, nor does the same one confirmed again', async () => {
    await confirm(nobody)
    await confirm(asUser('alice'))
    await confirm(asUser('alice'))
    await confirm(nobody)
    await confirm(asUser('alice'))
    expect(loadDocument).not.toHaveBeenCalled()
  })

  it('an outage never replaces it, nor does the same account after the outage', async () => {
    vi.useFakeTimers()
    await confirm(asUser('alice'))
    vi.mocked(getCurrentUser).mockRejectedValue({ response: { status: 503 } })
    const pending = useAuthStore().fetchCurrentUser()
    await vi.runAllTimersAsync()
    await pending
    expect(useAuthStore().serverUnavailable).toBe(true)
    await confirm(asUser('alice'))
    expect(loadDocument).not.toHaveBeenCalled()
  })
})
