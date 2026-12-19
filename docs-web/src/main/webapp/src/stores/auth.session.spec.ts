import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createApp } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { VueQueryPlugin, QueryObserver } from '@tanstack/vue-query'
import { createRouter, createMemoryHistory } from 'vue-router'
import { flushPromises } from '@vue/test-utils'

// The document is replaced when the account changes, but until that load happens (or where an account
// signs in over a session found still alive) whatever the client cached for the previous account is
// in memory. The real app QueryClient, Pinia, router, auth store and tag-filter store run here; only
// the network and the document load, which jsdom does not have, are stubbed.
vi.mock('../api/user', () => ({ getCurrentUser: vi.fn(), login: vi.fn(), logout: vi.fn() }))
vi.mock('../i18n', () => ({ setLocale: vi.fn() }))
vi.mock('../loadDocument', () => ({ loadDocument: vi.fn() }))
vi.mock('../api/tag', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/tag')>()),
  listTags: vi.fn(),
  getTagStats: vi.fn(() => Promise.resolve({ data: { stats: {}, subtree: {} } })),
  getTagFacets: vi.fn(() => Promise.resolve({ data: {} })),
  getTagCoOccurrence: vi.fn(() => Promise.resolve({ data: { pairs: [] } })),
}))

import { getCurrentUser, login as apiLogin, logout as apiLogout } from '../api/user'
import { listTags, type Tag } from '../api/tag'
import { queryClient } from '../queryClient'
import { queryKeys } from '../api/queryKeys'
import { useAuthStore } from './auth'
import { useTagFilterStore } from './tagFilter'
import { useRelationSortStore } from './relationSort'
import { setLocale } from '../i18n'
import { resetSessionClientState } from '../sessionReset'

const asUser = (username: string, extra: Record<string, unknown> = {}) =>
  ({
    data: {
      ...extra,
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

const tag = (id: string, name: string): Tag => ({ id, name, color: '#3a87ad' }) as Tag
const tagsOf: Record<string, Tag[]> = {
  alice: [tag('t-alice', 'alice-private-medical'), tag('t-alice-2', 'alice-private-therapy')],
  bob: [tag('t-bob', 'bob-invoices')],
}
let currentAccount = 'alice'
let router: ReturnType<typeof createRouter>
const listTagsCalls = () => vi.mocked(listTags).mock.calls.length
// The document list's own key shape (DocumentList.vue), for Alice's filter.
const DOC_LIST_KEY = [
  ...queryKeys.documents(),
  {
    search: 'tag:alice-private-medical !tag:alice-private-therapy diagnosis',
    tagMode: 'and',
    workflowMe: false,
    favoritesMe: false,
    offset: 0,
    limit: 20,
    sortField: 'create_date',
    sortOrder: -1,
  },
]
const ALICE_FILTER = { tags: 't-alice', exclude: 't-alice-2', search: 'diagnosis' }

function signInAs(account: string) {
  currentAccount = account
  vi.mocked(getCurrentUser).mockResolvedValue(asUser(account))
}

beforeEach(async () => {
  vi.clearAllMocks()
  queryClient.clear()
  vi.mocked(apiLogin).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogin>>)
  vi.mocked(apiLogout).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogout>>)
  vi.mocked(listTags).mockImplementation(() =>
    Promise.resolve({ data: { tags: tagsOf[currentAccount] ?? [] } }) as ReturnType<typeof listTags>,
  )

  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/document', name: 'documents', component: { render: () => null } },
      { path: '/login', name: 'login', component: { render: () => null } },
    ],
  })
  const pinia = createPinia()
  createApp({ render: () => null }).use(pinia).use(VueQueryPlugin, { queryClient }).use(router)
  setActivePinia(pinia)
  await router.push('/document')

  // Alice is signed in, her tag tree has loaded, her document list is cached, she has one tag
  // selected, one excluded, a search typed, a subtree expanded and the related documents sorted.
  signInAs('alice')
  await useAuthStore().fetchCurrentUser()
  const filter = useTagFilterStore()
  await flushPromises()
  queryClient.setQueryData(DOC_LIST_KEY, { documents: [{ id: 'd-alice', title: 'alice-diagnosis' }] })
  // Settle each step: a filter change rewrites the URL, and the URL rewrite re-hydrates the store.
  filter.toggleTag('t-alice')
  await flushPromises()
  filter.toggleTag('t-alice-2')
  filter.toggleTag('t-alice-2')
  await flushPromises()
  filter.setExpandedKeys({ 't-alice': true })
  useRelationSortStore().sort = { field: 'title', direction: 'asc' }
  filter.searchText = 'diagnosis'
  filter.debouncedText = 'diagnosis'
  await flushPromises()
  expect(router.currentRoute.value.query).toMatchObject(ALICE_FILTER)
  expect(filter.combinedSearch).toBe((DOC_LIST_KEY[1] as { search: string }).search)
  expect(filter.searchText).toBe('diagnosis')
  expect(filter.allTags.map((t) => t.name)).toEqual(tagsOf.alice.map((t) => t.name))
  expect(filter.selectedTagIds.has('t-alice')).toBe(true)
  expect(filter.excludedTagIds.has('t-alice-2')).toBe(true)
  expect(listTagsCalls()).toBe(1)
})

function expectNoAliceStateLeft() {
  expect(queryClient.getQueryData(queryKeys.tags()), 'Alice’s tag list is still cached').not.toEqual(
    tagsOf.alice,
  )
  expect(queryClient.getQueryData(DOC_LIST_KEY), 'Alice’s document list is still cached').toBeUndefined()
  const filter = useTagFilterStore()
  expect(filter.allTags.map((t) => t.name), 'Alice’s tags still render').not.toContain('alice-private-medical')
  expect([...filter.selectedTagIds], 'Alice’s tag selection survived').toEqual([])
  expect([...filter.excludedTagIds], 'Alice’s exclusion survived').toEqual([])
  expect(filter.searchText, 'Alice’s search survived').toBe('')
  expect(filter.debouncedText).toBe('')
  expect(filter.expandedKeys, 'Alice’s expanded subtree survived').toEqual({})
  expect(useRelationSortStore().sort, 'Alice’s related-documents order survived').toBeNull()
}

describe('per-session client state across an account change', () => {
  it('logout leaves none of the signed-out account’s cached data or filters behind', async () => {
    await useAuthStore().logout()
    await flushPromises()
    expectNoAliceStateLeft()
    expect(listTagsCalls(), 'nothing is fetched without a session').toBe(1)
    // The logout's own navigation decides where the browser goes; emptying the filters must not
    // rewrite the document-list URL underneath it.
    expect(router.currentRoute.value.query).toMatchObject(ALICE_FILTER)
  })

  it('the next account to sign in on the same tab gets a fresh tag list, not the previous one’s', async () => {
    await useAuthStore().logout()
    signInAs('bob')
    await useAuthStore().login('bob', 'pw', false)
    await flushPromises()
    expectNoAliceStateLeft()
    expect(listTagsCalls(), 'Bob’s tag list was fetched afresh').toBe(2)
    expect(useTagFilterStore().allTags.map((t) => t.name)).toEqual(['bob-invoices'])
  })

  it('a different account confirmed without a logout in between (expired session, new sign-in) also starts clean', async () => {
    signInAs('bob')
    await useAuthStore().login('bob', 'pw', false)
    await flushPromises()
    expectNoAliceStateLeft()
    expect(listTagsCalls(), 'Bob’s tag list was fetched afresh').toBe(2)
    expect(useTagFilterStore().allTags.map((t) => t.name)).toEqual(['bob-invoices'])
  })

  it('two overlapping confirmations of the new account (two guarded navigations) reset and refetch once', async () => {
    await useAuthStore().logout()
    signInAs('bob')
    // Both ask before either answers; the answers then arrive one after the other.
    const answers: Array<() => void> = []
    vi.mocked(getCurrentUser).mockImplementation(
      () => new Promise((resolve) => answers.push(() => resolve(asUser('bob')))),
    )
    const first = useAuthStore().fetchCurrentUser()
    const second = useAuthStore().fetchCurrentUser()
    await flushPromises()
    expect(answers).toHaveLength(2)
    answers[0]()
    await first
    await flushPromises()
    answers[1]()
    await second
    await flushPromises()
    expect(listTagsCalls(), 'one fresh tag-list request for Bob, not one per confirmation').toBe(2)
    expect(useTagFilterStore().allTags.map((t) => t.name)).toEqual(['bob-invoices'])
  })

  it('a session found expired drops the account’s data without fetching anything', async () => {
    vi.mocked(getCurrentUser).mockRejectedValue({ response: { status: 401 } })
    await useAuthStore().fetchCurrentUser()
    await flushPromises()
    expectNoAliceStateLeft()
    expect(listTagsCalls(), 'nothing is fetched without a session').toBe(1)
  })

  it('a logout whose request fails still drops the account’s data', async () => {
    vi.mocked(apiLogout).mockRejectedValue(new Error('network down'))
    await expect(useAuthStore().logout()).rejects.toThrow('network down')
    await flushPromises()
    expectNoAliceStateLeft()
  })

  it('keeps the instance branding the app root watches: it is public and the same for every account', async () => {
    const getTheme = vi.fn(() => Promise.resolve({ name: 'Family archive' }))
    const branding = new QueryObserver(queryClient, {
      queryKey: queryKeys.theme(),
      queryFn: getTheme,
      staleTime: Infinity,
    })
    const unsubscribe = branding.subscribe(() => {})
    await flushPromises()
    expect(branding.getCurrentResult().data).toEqual({ name: 'Family archive' })

    await useAuthStore().logout()
    await flushPromises()
    expect(branding.getCurrentResult().data, 'the login page keeps the brand').toEqual({ name: 'Family archive' })
    signInAs('bob')
    await useAuthStore().login('bob', 'pw', false)
    await flushPromises()
    expect(branding.getCurrentResult().data).toEqual({ name: 'Family archive' })
    expect(getTheme, 'no refetch of a theme that never expires').toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('a sign-in followed at once by a sign-out fetches nothing for the session that already ended', async () => {
    resetSessionClientState(true)
    resetSessionClientState(false)
    await flushPromises()
    expect(listTagsCalls(), 'the refetch queued for the first session is dropped').toBe(1)
    expect(queryClient.getQueryData(queryKeys.tags())).toBeUndefined()
  })

  it('reopening the same filtered list after signing out and in again applies its filter', async () => {
    const filtered = router.currentRoute.value.fullPath
    await useAuthStore().logout()
    await router.push({ name: 'login', query: { local: '1' } })
    await useAuthStore().login('alice', 'pw', false)
    await flushPromises()
    // Straight back to the list she had open (a bookmark, a pasted link).
    await router.push(filtered)
    await flushPromises()
    const filter = useTagFilterStore()
    expect([...filter.selectedTagIds], 'the reopened filter is applied').toEqual(['t-alice'])
    expect([...filter.excludedTagIds]).toEqual(['t-alice-2'])
    expect(filter.searchText).toBe('diagnosis')
    expect(router.currentRoute.value.query, 'the filter stays in the URL').toMatchObject(ALICE_FILTER)
  })

  it('logout puts back this device’s own language when the account’s server preference had chosen it', async () => {
    localStorage.removeItem('teedy-locale')
    await useAuthStore().logout()
    signInAs('bob')
    vi.mocked(getCurrentUser).mockResolvedValue(asUser('bob', { locale: 'de' }))
    await useAuthStore().login('bob', 'pw', false)
    expect(vi.mocked(setLocale)).toHaveBeenLastCalledWith('de')
    await useAuthStore().logout()
    await flushPromises()
    expect(vi.mocked(setLocale), 'the next account does not inherit Bob’s language').toHaveBeenLastCalledWith('en')
  })

  it('logout leaves an explicit on-device language choice alone', async () => {
    localStorage.setItem('teedy-locale', 'fr')
    try {
      await useAuthStore().logout()
      vi.mocked(getCurrentUser).mockResolvedValue(asUser('bob', { locale: 'de' }))
      await useAuthStore().login('bob', 'pw', false)
      await useAuthStore().logout()
      await flushPromises()
      expect(vi.mocked(setLocale), 'the server preference never overrides the device choice').not.toHaveBeenCalledWith('de')
      expect(vi.mocked(setLocale)).not.toHaveBeenCalledWith('en')
    } finally {
      localStorage.removeItem('teedy-locale')
    }
  })

  it('logout keeps a language chosen on this device after the server preference had seeded another', async () => {
    localStorage.removeItem('teedy-locale')
    try {
      await useAuthStore().logout()
      signInAs('bob')
      vi.mocked(getCurrentUser).mockResolvedValue(asUser('bob', { locale: 'de' }))
      await useAuthStore().login('bob', 'pw', false)
      expect(vi.mocked(setLocale)).toHaveBeenLastCalledWith('de')
      // Bob then picks French on this device, which stores it as the device's explicit choice.
      localStorage.setItem('teedy-locale', 'fr')
      const callsBeforeLogout = vi.mocked(setLocale).mock.calls.length
      await useAuthStore().logout()
      await flushPromises()
      expect(vi.mocked(setLocale).mock.calls.length, 'logout restores a language').toBeGreaterThan(callsBeforeLogout)
      expect(vi.mocked(setLocale), 'the device choice survives the sign-out').toHaveBeenLastCalledWith('fr')
    } finally {
      localStorage.removeItem('teedy-locale')
    }
  })

  it('re-confirming the same account keeps the cache and the filters (no refetch storm)', async () => {
    await useAuthStore().fetchCurrentUser()
    await flushPromises()
    expect(queryClient.getQueryData(queryKeys.tags())).toEqual(tagsOf.alice)
    expect(queryClient.getQueryData(DOC_LIST_KEY)).toBeDefined()
    const filter = useTagFilterStore()
    expect(filter.selectedTagIds.has('t-alice')).toBe(true)
    expect(filter.searchText).toBe('diagnosis')
    expect(listTagsCalls(), 'no refetch for the same account').toBe(1)
  })
})
