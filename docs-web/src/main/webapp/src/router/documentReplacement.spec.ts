import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import en from '../locale/en.json'

// The real router, guard, auth store, axios client and login view run here. Only the network and
// the browser's own document load (which jsdom does not have) are stubbed.
const loadDocument = vi.hoisted(() => vi.fn())
vi.mock('../loadDocument', () => ({ loadDocument }))
vi.mock('../api/user', () => ({
  getCurrentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  requestPasswordReset: vi.fn(),
}))
vi.mock('../api/app', () => ({ getAppInfo: vi.fn(() => Promise.resolve({})) }))
vi.mock('../api/theme', () => ({ getTheme: vi.fn(() => Promise.resolve({})) }))
vi.mock('../i18n', () => ({ setLocale: vi.fn() }))

import { getCurrentUser, login as apiLogin, logout as apiLogout } from '../api/user'
import { getAppInfo } from '../api/app'
import api from '../api/client'
import router from './index'
import { useAuthStore } from '../stores/auth'
import Login from '../views/Login.vue'
import AppHeader from '../components/AppHeader.vue'

type UserResponse = Awaited<ReturnType<typeof getCurrentUser>>
const asUser = (username: string) =>
  ({ status: 200, data: { anonymous: false, username, base_functions: [], groups: [] } }) as unknown as UserResponse
const nobody = { status: 200, data: { anonymous: true } } as unknown as UserResponse
const outage = { response: { status: 503 } }

const serverSays = (answer: UserResponse) => vi.mocked(getCurrentUser).mockResolvedValue(answer)
const hrefs = () => loadDocument.mock.calls.map(([href]) => href)

// A navigation in a document that is about to be replaced never settles, so it is not awaited.
async function go(to: Parameters<typeof router.push>[0]) {
  void router.push(to)
  await settle()
}
async function settle() {
  await flushPromises()
  await vi.dynamicImportSettled()
  await flushPromises()
}

// What a load gives the app: new stores, and nothing on its way out any more.
function freshDocument() {
  setActivePinia(createPinia())
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
}

beforeEach(async () => {
  // Park the one router of this file on a public page, outside the document under test.
  freshDocument()
  serverSays(nobody)
  await go('/share/parked/parked')
  freshDocument()
  vi.clearAllMocks()
  vi.mocked(apiLogin).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogin>>)
  vi.mocked(apiLogout).mockResolvedValue({ data: {} } as Awaited<ReturnType<typeof apiLogout>>)
})

async function aliceAtWork() {
  serverSays(asUser('alice'))
  await go('/settings/account')
  expect(router.currentRoute.value.name).toBe('settings-account')
  expect(hrefs()).toEqual([])
}

describe('the login screen in a document an account has worked in', () => {
  beforeEach(aliceAtWork)

  it('is a full load of the same target after a sign-out, query included', async () => {
    await useAuthStore().logout()
    await go({ name: 'login', query: { local: '1' } })
    expect(hrefs()).toEqual(['#/login?local=1'])
    expect(router.currentRoute.value.name, 'the login screen did not open here').toBe('settings-account')
  })

  it('is a full load after a sign-out whose request failed', async () => {
    vi.mocked(apiLogout).mockRejectedValue(new Error('network down'))
    await expect(useAuthStore().logout()).rejects.toThrow('network down')
    await go({ name: 'login', query: { local: '1' } })
    expect(hrefs()).toEqual(['#/login?local=1'])
  })

  it('is a full load when the address is typed while still signed in', async () => {
    await go('/login')
    expect(hrefs()).toEqual(['#/login'])
    expect(router.currentRoute.value.name).toBe('settings-account')
  })

  it('is a full load when the guard sends an expired session there', async () => {
    serverSays(nobody)
    await useAuthStore().fetchCurrentUser()
    expect(hrefs(), 'finding the session gone replaces nothing by itself').toEqual([])
    await go('/tag')
    expect(hrefs()).toEqual(['#/login'])
  })

  it('is loaded once for several 401 answers arriving together', async () => {
    const refused = () =>
      api.get('/anything', {
        adapter: (config) => Promise.reject({ config, response: { status: 401 } }),
      })
    const answers = await Promise.allSettled([refused(), refused(), refused()])
    expect(answers.map((a) => a.status)).toEqual(['rejected', 'rejected', 'rejected'])
    await vi.waitFor(() => expect(hrefs()).toEqual(['#/login']))
    await settle()
    expect(hrefs()).toEqual(['#/login'])
  })

  it('a sign-out answered with 401 keeps the local query', async () => {
    vi.mocked(apiLogout).mockImplementation(() => refusedRequest('/user/logout'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await clickSignOut()
    await settle()
    expect(hrefs()).toEqual(['#/login?local=1&signout=failed'])
  })

  it('a 401 to something else while the sign-out is pending does not end it early', async () => {
    let answer: () => void = () => {}
    vi.mocked(apiLogout).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ data: {} } as Awaited<ReturnType<typeof apiLogout>>))),
    )
    await clickSignOut()
    await expect(refusedRequest('/document/list')).rejects.toBeDefined()
    await settle()
    expect(hrefs(), 'the sign-out may still name an identity provider to go to').toEqual([])
    answer()
    await settle()
    expect(hrefs()).toEqual(['#/login?local=1'])
  })

  it('a password-reset link opened in it is a full load too', async () => {
    await go('/password-reset/key')
    expect(hrefs()).toEqual(['#/password-reset/key'])
    expect(router.currentRoute.value.name).toBe('settings-account')
  })

  it('a later 401 does not change the address already being loaded', async () => {
    await useAuthStore().logout()
    loadDocument.mockImplementationOnce((href: string) => window.history.replaceState(null, '', href))
    await go({ name: 'login', query: { local: '1' } })
    await expect(
      api.get('/late', { adapter: (config) => Promise.reject({ config, response: { status: 401 } }) }),
    ).rejects.toBeDefined()
    expect(window.location.hash).toBe('#/login?local=1')
  })

  it('a late navigation of the first account goes nowhere and starts no second load', async () => {
    await useAuthStore().logout()
    await go({ name: 'login', query: { local: '1' } })
    vi.mocked(getCurrentUser).mockClear()
    await go('/settings/about-the-copy')
    expect(router.currentRoute.value.name).toBe('settings-account')
    expect(hrefs()).toEqual(['#/login?local=1'])
    expect(getCurrentUser, 'the dying document asks nothing more').not.toHaveBeenCalled()
  })

  it('opens in place during an outage, and is a full load once the retry finds nobody signed in', async () => {
    vi.mocked(getCurrentUser).mockRejectedValue(outage)
    await useAuthStore().fetchCurrentUser()
    await go('/tag')
    expect(router.currentRoute.value.name, 'the outage surface is shown').toBe('login')
    expect(hrefs()).toEqual([])

    const wrapper = mountLogin()
    await flushPromises()
    let answer: (user: UserResponse) => void = () => {}
    vi.mocked(getCurrentUser).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    await wrapper.getComponent({ name: 'ErrorState' }).vm.$emit('retry')
    await flushPromises()
    expect(wrapper.find('#login-user').exists(), 'no credentials are asked for while it retries').toBe(false)
    answer(nobody)
    await settle()
    expect(hrefs()).toEqual(['#/login'])
  })

  it('the same account after an outage and its retry goes on in place', async () => {
    vi.mocked(getCurrentUser).mockRejectedValue(outage)
    await useAuthStore().fetchCurrentUser()
    await go('/tag')
    const wrapper = mountLogin()
    await flushPromises()
    serverSays(asUser('alice'))
    await wrapper.getComponent({ name: 'ErrorState' }).vm.$emit('retry')
    await settle()
    expect(router.currentRoute.value.name).toBe('documents')
    expect(hrefs()).toEqual([])
  })
})

describe('the login screen in a fresh document', () => {
  it('opens in place for a visitor nobody has signed in for', async () => {
    serverSays(nobody)
    await go('/settings/account')
    expect(router.currentRoute.value.name).toBe('login')
    expect(hrefs()).toEqual([])
  })

  it('opens in place although the server still knows the session (a failed sign-out) — no reload loop', async () => {
    serverSays(asUser('alice'))
    await go('/login?local=1')
    expect(useAuthStore().username).toBe('alice')
    expect(router.currentRoute.value.fullPath).toBe('/login?local=1')
    await go('/login')
    expect(router.currentRoute.value.fullPath).toBe('/login')
    expect(hrefs()).toEqual([])
  })

  it('keeps a refused sign-in and a code challenge in place', async () => {
    serverSays(nobody)
    await go('/login')
    vi.mocked(apiLogin).mockRejectedValueOnce({ response: { status: 403 } })
    await expect(useAuthStore().login('alice', 'wrong', false)).rejects.toBeDefined()
    vi.mocked(apiLogin).mockRejectedValueOnce({
      response: { status: 400, data: { type: 'ValidationCodeRequired' } },
    })
    await expect(useAuthStore().login('alice', 'right', false)).rejects.toBeDefined()
    expect(router.currentRoute.value.name).toBe('login')
    expect(hrefs()).toEqual([])
  })

  it.each(['alice', 'guest'])('the first sign-in (%s) goes on in place; signing out then loads', async (account) => {
    serverSays(nobody)
    await go('/login')
    serverSays(asUser(account))
    await useAuthStore().login(account, 'pw', false)
    await go({ name: 'documents' })
    expect(router.currentRoute.value.name).toBe('documents')
    expect(hrefs()).toEqual([])

    await useAuthStore().logout()
    await go({ name: 'login', query: { local: '1' } })
    expect(hrefs()).toEqual(['#/login?local=1'])
  })

  it('is reached in place from a completed password reset, whose message lives in memory', async () => {
    // Opened from a mail in a browser that still has a session.
    serverSays(asUser('alice'))
    await go('/password-reset/key')
    await go({ name: 'login' })
    expect(router.currentRoute.value.name).toBe('login')
    expect(hrefs()).toEqual([])
  })
})

describe('a sign-out the server did not confirm', () => {
  const failures = {
    'no answer': new Error('timeout of 10000ms exceeded'),
    'a gateway error': { response: { status: 502 } },
    'a refused CSRF token': { response: { status: 403, data: { type: 'CsrfError' } } },
    'a refusal without a session': { response: { status: 403, data: { type: 'ForbiddenError' } } },
    'a 401': { response: { status: 401 } },
  }

  // The header ends the first document; what it loads instead then starts with nothing but its address.
  async function signOutFails(failure: unknown, then: () => void) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await aliceAtWork()
    vi.mocked(apiLogout).mockRejectedValue(failure)
    await clickSignOut()
    await settle()
    expect(hrefs(), 'what alice had on screen is gone').toHaveLength(1)
    const address = hrefs()[0].slice(1)
    freshDocument()
    then()
    await go(address)
    // The guard asks a second time before it calls the server unreachable.
    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('login'), { timeout: 3000 })
    const wrapper = mountLogin()
    await settle()
    return wrapper
  }
  const answersWith = (logoutUrl?: string) =>
    vi.mocked(apiLogout).mockResolvedValue({ data: { logout_url: logoutUrl } } as Awaited<ReturnType<typeof apiLogout>>)
  const retry = async (wrapper: ReturnType<typeof mountLogin>) => {
    await wrapper.get('.teedy-error button').trigger('click')
    await settle()
  }
  function expectWarning(wrapper: ReturnType<typeof mountLogin>) {
    expect(wrapper.findAll('input'), 'no form that looks like being signed out').toHaveLength(0)
    expect(wrapper.get('[role="alert"]').text()).toContain(en.ui.sign_out_unconfirmed)
  }
  function expectForm(wrapper: ReturnType<typeof mountLogin>) {
    expect(wrapper.find('#login-user').exists()).toBe(true)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(router.currentRoute.value.fullPath, 'a later visit does not warn again').toBe('/login?local=1')
  }

  it.each(['no answer', 'a gateway error', 'a refused CSRF token'] as const)(
    '%s, and the session is still there: says so, and signs out on retry',
    async (failure) => {
      const wrapper = await signOutFails(failures[failure], () => serverSays(asUser('alice')))
      expectWarning(wrapper)
      await retry(wrapper)
      expectWarning(wrapper)
      answersWith()
      vi.mocked(apiLogout).mockClear()
      vi.mocked(getCurrentUser).mockImplementation(() =>
        Promise.resolve(vi.mocked(apiLogout).mock.calls.length ? nobody : asUser('alice')),
      )
      await retry(wrapper)
      expect(apiLogout).toHaveBeenCalledTimes(1)
      expectForm(wrapper)
      expect(router.currentRoute.value.name).toBe('login')
    },
  )

  it('is not called a sign-out while the server cannot say who is signed in', async () => {
    const wrapper = await signOutFails(failures['a gateway error'], () =>
      vi.mocked(getCurrentUser).mockRejectedValue(outage),
    )
    expectWarning(wrapper)
  })

  it.each(['no answer', 'a refusal without a session', 'a 401'] as const)(
    '%s, and the session is gone: that is signed out',
    async (failure) => {
      expectForm(await signOutFails(failures[failure], () => serverSays(nobody)))
    },
  )

  const inconclusive = {
    'a rate limit': () => Promise.reject({ response: { status: 429 } }),
    'another refusal': () => Promise.reject({ response: { status: 404 } }),
    'a lost connection': () => Promise.reject(new Error('network down')),
    'a page instead of the answer': () => Promise.resolve({ status: 200, data: '<html></html>' }),
    'an answer without the fact': () => Promise.resolve({ status: 200, data: {} }),
    'an answer a proxy changed': () => Promise.resolve({ status: 203, data: { anonymous: true } }),
    // The server checks the token only for a session that is open.
    'a refused CSRF token': () =>
      Promise.reject({
        response: { status: 403, data: { type: 'CsrfError', message: 'CSRF validation failed' } },
      }),
    // Two valid sign-ins for different accounts, for example.
    'a 401': () => Promise.reject({ response: { status: 401, data: { type: 'AuthenticationConflict' } } }),
  }
  const asked = (name: string) =>
    vi.mocked(getCurrentUser).mockImplementation(inconclusive[name as keyof typeof inconclusive] as never)

  it.each(Object.keys(inconclusive))('%s to the question who is signed in proves nothing', async (name) => {
    const wrapper = await signOutFails(failures['a gateway error'], () => asked(name))
    expectWarning(wrapper)
    expect(router.currentRoute.value.query, 'a reload warns again').toEqual({ local: '1', signout: 'failed' })
    expect(wrapper.text(), 'no way on is offered to an unknown account').not.toContain(en.ui.back_to_documents)
    answersWith()
    await retry(wrapper)
    expectWarning(wrapper)
    serverSays(nobody)
    await retry(wrapper)
    expectForm(wrapper)
  })

  it('does not open the documents while a retry is under way', async () => {
    const wrapper = await signOutFails(failures['a gateway error'], () => serverSays(asUser('alice')))
    const back = () => wrapper.findAll('button').find((b) => b.text() === en.ui.back_to_documents)!
    let answer: () => void = () => {}
    vi.mocked(apiLogout).mockImplementation(
      () => new Promise((resolve) => (answer = () => resolve({ data: {} } as Awaited<ReturnType<typeof apiLogout>>))),
    )
    await retry(wrapper)
    expect(back().attributes('disabled')).toBeDefined()
    await back().trigger('click')
    await settle()
    expect(router.currentRoute.value.name).toBe('login')
    serverSays(nobody)
    answer()
    await settle()
    expectForm(wrapper)
  })

  it('a retry that succeeds without ending the sign-in keeps the warning, and the documents stay reachable', async () => {
    // As behind a proxy that signs every request in by a header: there is no session to end.
    const wrapper = await signOutFails(failures['a gateway error'], () => serverSays(asUser('alice')))
    answersWith()
    await retry(wrapper)
    expectWarning(wrapper)
    await go('/settings/account')
    expect(router.currentRoute.value.name, 'by its address').toBe('settings-account')

    freshDocument()
    await go('/login?local=1&signout=failed')
    const again = mountLogin()
    await settle()
    const back = again.findAll('button').find((b) => b.text() === en.ui.back_to_documents)
    expect(back, 'by a button').toBeDefined()
    await back!.trigger('click')
    await settle()
    expect(router.currentRoute.value.name).toBe('documents')
    expect(hrefs()).toHaveLength(1)
  })

  it('an answer that comes after the page was left changes nothing there', async () => {
    const wrapper = await signOutFails(failures['a gateway error'], () => serverSays(asUser('alice')))
    let answer: (user: UserResponse) => void = () => {}
    vi.mocked(getCurrentUser).mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await retry(wrapper)
    await retry(wrapper)
    expect(apiLogout, 'one retry at a time').toHaveBeenCalledTimes(2)
    await go('/settings/account')
    answer(nobody)
    await settle()
    expect(router.currentRoute.value.name).toBe('settings-account')
    expect(hrefs()).toHaveLength(1)
  })

  it('a retry that finds the session gone meanwhile shows the form', async () => {
    const wrapper = await signOutFails(failures['a gateway error'], () => serverSays(asUser('alice')))
    expectWarning(wrapper)
    vi.mocked(apiLogout).mockRejectedValue(failures['a refusal without a session'])
    serverSays(nobody)
    await retry(wrapper)
    expectForm(wrapper)
  })

  it('a retry hands over to the identity provider like the first attempt', async () => {
    const wrapper = await signOutFails(failures['a gateway error'], () => serverSays(asUser('alice')))
    expectWarning(wrapper)
    answersWith('#end-session')
    await retry(wrapper)
    expect(window.location.hash).toMatch(/end-session$/)
    expect(wrapper.findAll('input')).toHaveLength(0)
  })
})

describe('the login view once an account has worked in the document', () => {
  // The route record still holds its lazy loader; a rejected one is a chunk that did not arrive.
  const documents = router.getRoutes().find((r) => r.name === 'documents')!
  const working = documents.components!.default
  afterEach(() => {
    documents.components!.default = working
  })
  function documentsChunk() {
    let settleChunk: { fail: () => void } = { fail: () => {} }
    documents.components!.default = (() =>
      new Promise((_, reject) => (settleChunk = { fail: () => reject(new Error('chunk not found')) }))) as never
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    return { fail: () => settleChunk.fail() }
  }
  function expectNoCredentials(wrapper: ReturnType<typeof mountLogin>) {
    expect(useAuthStore().hostsAccount).toBe(true)
    expect(wrapper.find('form').exists(), 'local form').toBe(false)
    expect(wrapper.findAll('input')).toHaveLength(0)
    expect(wrapper.text(), 'guest').not.toContain(en.login.login_as_guest)
    expect(wrapper.text(), 'identity provider').not.toContain(en.login.login_with_sso)
    expect(document.body.textContent, 'password recovery').not.toContain(en.ui.forgot_password.message)
  }
  async function openLogin() {
    vi.mocked(getAppInfo).mockResolvedValue({ guest_login: true, oidc_enabled: true } as never)
    serverSays(nobody)
    await go('/login?local=1')
    const wrapper = mountLogin()
    await flushPromises()
    expect(wrapper.text()).toContain(en.login.login_as_guest)
    return wrapper
  }

  it('asks for nothing when the documents do not load after a retry, and offers the retry again', async () => {
    await aliceAtWork()
    vi.mocked(getCurrentUser).mockRejectedValue(outage)
    await useAuthStore().fetchCurrentUser()
    await go('/tag')
    const wrapper = mountLogin()
    await flushPromises()
    const chunk = documentsChunk()
    serverSays(asUser('alice'))
    wrapper.getComponent({ name: 'ErrorState' }).vm.$emit('retry')
    await settle()
    expectNoCredentials(wrapper)
    chunk.fail()
    await settle()
    expectNoCredentials(wrapper)

    // A chunk that is gone (the server was upgraded meanwhile) never arrives in this document.
    wrapper.getComponent({ name: 'ErrorState' }).vm.$emit('retry')
    await settle()
    expect(hrefs()).toEqual(['#/document'])
    expectNoCredentials(wrapper)
  })

  it('a retry after that which finds the session gone loads the login screen', async () => {
    const wrapper = await openLogin()
    const chunk = documentsChunk()
    serverSays(asUser('alice'))
    await wrapper.get('form').trigger('submit')
    await settle()
    chunk.fail()
    await settle()
    serverSays(nobody)
    wrapper.getComponent({ name: 'ErrorState' }).vm.$emit('retry')
    await settle()
    expect(hrefs()).toHaveLength(1)
    expect(hrefs()[0]).toMatch(/^#\/login/)
    expectNoCredentials(wrapper)
  })

  it('asks for nothing while the documents load after a first sign-in, nor when they fail to', async () => {
    const wrapper = await openLogin()
    await wrapper.get('.forgot-link').trigger('click')
    await flushPromises()
    expect(document.body.textContent).toContain(en.ui.forgot_password.message)
    const chunk = documentsChunk()
    serverSays(asUser('alice'))
    await wrapper.get('form').trigger('submit')
    await settle()
    expectNoCredentials(wrapper)
    expect(wrapper.findComponent({ name: 'ErrorState' }).exists(), 'loading is not an error').toBe(false)
    chunk.fail()
    await settle()
    expectNoCredentials(wrapper)
    expect(wrapper.findComponent({ name: 'ErrorState' }).exists()).toBe(true)
  })
})

async function clickSignOut() {
  const wrapper = mount(AppHeader, {
    global: {
      plugins: [router, createI18n({ legacy: false, locale: 'en', messages: { en } }), PrimeVue],
      stubs: { AboutDialog: true },
      directives: { tooltip: {} },
    },
  })
  await wrapper.get(`button[aria-label="${en.index.logout}"]`).trigger('click')
}

function refusedRequest(url: string) {
  return api.get(url, { adapter: (config) => Promise.reject({ config, response: { status: 401 } }) })
}

function mountLogin() {
  return mount(Login, {
    global: {
      plugins: [
        router,
        createI18n({ legacy: false, locale: 'en', messages: { en } }),
        PrimeVue,
        ToastService,
        [VueQueryPlugin, { queryClient: new QueryClient() }],
      ],
    },
  })
}
