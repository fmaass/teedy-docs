import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'

// Review round 1, finding 1 — the thumbnail watch (#343) belongs to ONE session. Logout is an SPA
// route change, so without a reset the next account on a shared browser would keep polling the
// previous account's documents with its own credentials. The auth store is the one place every
// session transition passes through; the real store, file.ts and watcher run here, only the
// network is stubbed.
vi.mock('../api/user', () => ({ getCurrentUser: vi.fn(), login: vi.fn(), logout: vi.fn() }))
vi.mock('../i18n', () => ({ setLocale: vi.fn() }))
vi.mock('../loadDocument', () => ({ loadDocument: vi.fn() }))
const net = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('../api/client', () => ({ default: { get: net.get } }))

import { getCurrentUser, login as apiLogin, logout as apiLogout } from '../api/user'
import { useAuthStore } from './auth'
import { getFileUrl, markThumbnailGenerated, resetThumbnailGenerations } from '../api/file'
import { watchProcessingThumbnails, resetThumbnailWatch } from '../api/thumbnailReadiness'
import { POLL_INTERVAL_MS } from '../utils/fileProcessing'

const asUser = (username: string) =>
  ({
    data: {
      anonymous: false,
      username,
      email: '',
      storage_current: 0,
      storage_quota: 0,
      groups: [],
      is_default_password: false,
      base_functions: [],
    },
  }) as unknown as Awaited<ReturnType<typeof getCurrentUser>>

const fileListCalls = () => net.get.mock.calls.filter((c) => c[0] === '/file/list').length

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  net.get.mockImplementation(() => Promise.resolve({ data: { files: [{ id: 'f1', processing: true }] } }))
  vi.mocked(apiLogin).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogin>>)
  vi.mocked(apiLogout).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogout>>)
  resetThumbnailWatch()
  resetThumbnailGenerations()
  setActivePinia(createPinia())
  vi.mocked(getCurrentUser).mockResolvedValue(asUser('alice'))
  await useAuthStore().fetchCurrentUser()
})

afterEach(() => {
  resetThumbnailWatch()
  vi.useRealTimers()
})

describe('thumbnail watch across sessions (#343)', () => {
  it('logout stops polling the previous account and forgets its generations', async () => {
    watchProcessingThumbnails('alice-doc', [{ id: 'f1', processing: true }])
    markThumbnailGenerated('f9')
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(fileListCalls()).toBe(1)

    await useAuthStore().logout()
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(fileListCalls(), 'no poll after logout').toBe(1)
    expect(getFileUrl('f9', 'thumb')).toBe('api/file/f9/data?size=thumb')
  })

  it('logging in as a different user stops polling the previous account', async () => {
    watchProcessingThumbnails('alice-doc', [{ id: 'f1', processing: true }])
    vi.mocked(getCurrentUser).mockResolvedValue(asUser('bob'))
    await useAuthStore().login('bob', 'pw', false)
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(fileListCalls(), 'Bob never polls Alice’s document').toBe(0)
  })

  it('the same user signing in again keeps the watch', async () => {
    watchProcessingThumbnails('alice-doc', [{ id: 'f1', processing: true }])
    await useAuthStore().fetchCurrentUser()
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(fileListCalls()).toBe(1)
  })

  it('a poll still in flight at logout cannot change a URL when it answers', async () => {
    let answer: (() => void) | null = null
    net.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          answer = () => resolve({ data: { files: [{ id: 'f1', processing: false }] } })
        }),
    )
    watchProcessingThumbnails('alice-doc', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    expect(answer).not.toBeNull()
    await useAuthStore().logout()
    answer!()
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb')
    expect(fileListCalls()).toBe(1)
  })

  // Review round 2, finding 1: the new credential is installed before /user answers.
  it('no poll runs between the login request and the /user answer', async () => {
    watchProcessingThumbnails('alice-doc', [{ id: 'f1', processing: true }])
    let answerUser: () => void = () => {}
    vi.mocked(getCurrentUser).mockImplementationOnce(
      () => new Promise((resolve) => (answerUser = () => resolve(asUser('bob')))),
    )
    const login = useAuthStore().login('bob', 'pw', false)
    await vi.advanceTimersByTimeAsync(3 * POLL_INTERVAL_MS)
    expect(fileListCalls(), 'Alice’s document is never asked with Bob’s cookie').toBe(0)
    answerUser()
    await login
  })

  // Review round 2, finding 2: an outage says nothing about who is signed in.
  const outage = { response: { status: 503 } }
  async function fetchThroughOutage() {
    vi.mocked(getCurrentUser).mockRejectedValueOnce(outage).mockRejectedValueOnce(outage)
    const pending = useAuthStore().fetchCurrentUser()
    await vi.advanceTimersByTimeAsync(1000)
    await pending
    expect(useAuthStore().serverUnavailable, 'the outage was recognised').toBe(true)
  }

  it('the same account after an outage keeps the watch', async () => {
    watchProcessingThumbnails('alice-doc', [{ id: 'f1', processing: true }])
    await fetchThroughOutage()
    vi.mocked(getCurrentUser).mockResolvedValue(asUser('alice'))
    await useAuthStore().fetchCurrentUser()
    const before = fileListCalls()
    await vi.advanceTimersByTimeAsync(2 * POLL_INTERVAL_MS)
    expect(fileListCalls(), 'still polling for Alice').toBeGreaterThan(before)
  })

  it('an anonymous answer after an outage ends the previous account’s watch', async () => {
    watchProcessingThumbnails('alice-doc', [{ id: 'f1', processing: true }])
    await fetchThroughOutage()
    vi.mocked(getCurrentUser).mockResolvedValue({
      data: { anonymous: true, username: 'guest' },
    } as unknown as Awaited<ReturnType<typeof getCurrentUser>>)
    await useAuthStore().fetchCurrentUser()
    const before = fileListCalls()
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(fileListCalls(), 'no poll once nobody is signed in').toBe(before)
  })
})
