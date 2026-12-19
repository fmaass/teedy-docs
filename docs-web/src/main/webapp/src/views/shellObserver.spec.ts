import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { Browser } from '@playwright/test'
import { createPinia, setActivePinia } from 'pinia'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'

// The e2e suite watches from inside the page which shell is on screen (e2e/shell.ts). Here the script it
// injects runs on the app as it is assembled in the browser: the real root component, router and shells.
vi.mock('../api/client', () => {
  const pending = () => new Promise(() => {})
  return { default: { get: pending, post: pending, put: pending, delete: pending } }
})

import App from '../App.vue'
import { i18n } from '../i18n'
import router from '../router'
import { useAuthStore } from '../stores/auth'
import { carryShell, expectShellFromNowOn, takeShellViolations } from '../../e2e/shell'

vi.setConfig({ testTimeout: 20_000 })

type PageScript = (arg: unknown) => void
const observers: MutationObserver[] = []
let root: HTMLElement

/** A page of a prepared context: runs its scripts and wires its binding the way the browser would. */
async function openPage(shell: 'old' | 'new') {
  const context = {
    exposeBinding: async (name: string, fn: (source: unknown, report: unknown) => void) => {
      ;(window as unknown as Record<string, unknown>)[name] = async (report: unknown) => fn({ context }, report)
    },
    addInitScript: async (script: PageScript, arg: unknown) => script(arg),
  }
  const browser = { newContext: async () => context } as unknown as Browser
  expectShellFromNowOn(await carryShell(browser).newContext(), shell)
  if (shell === 'new') localStorage.setItem('teedy-shell', 'new')
}

async function show(path: string) {
  await router.push(path)
  mount(App, {
    attachTo: root,
    global: {
      plugins: [router, i18n, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient: new QueryClient() }]],
    },
  })
  await flushPromises()
}

function signIn() {
  const auth = useAuthStore()
  auth.user = { anonymous: false, username: 'admin', base_functions: ['ADMIN'] } as unknown as typeof auth.user
  auth.initialized = true
  return auth
}

beforeEach(() => {
  localStorage.clear()
  takeShellViolations()
  const Original = MutationObserver
  vi.stubGlobal(
    'MutationObserver',
    class extends Original {
      constructor(callback: MutationCallback) {
        super(callback)
        observers.push(this)
      }
    },
  )
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  setActivePinia(createPinia())
  root = document.createElement('div')
  root.id = 'app'
  document.body.replaceChildren(root)
})

afterEach(() => {
  observers.splice(0).forEach((observer) => observer.disconnect())
  vi.unstubAllGlobals()
})

describe.each(['old', 'new'] as const)('the shell check in a page, %s shell expected', (shell) => {
  beforeEach(() => openPage(shell))

  it('accepts the signed-in app', async () => {
    signIn()
    await show('/settings')
    expect(document.querySelector('.settings-hub')).not.toBeNull()
    expect(takeShellViolations()).toEqual([])
  })

  it('reports the other shell', async () => {
    localStorage.setItem('teedy-shell', shell === 'new' ? 'old' : 'new')
    signIn()
    await show('/settings')
    expect(takeShellViolations()).toEqual([expect.stringContaining(`expected the ${shell} shell`)])
  })

  it('reports a signed-in screen without any shell', async () => {
    const app = document.createElement('div')
    app.innerHTML = '<div class="settings-hub"></div>'
    root.append(app)
    await flushPromises()
    expect(takeShellViolations()).toEqual([expect.stringContaining('no shell')])
  })

  it('accepts the time before the app has put anything on screen', async () => {
    root.append(document.createComment('v-if'))
    document.body.append(document.createElement('div'))
    await flushPromises()
    expect(takeShellViolations()).toEqual([])
  })

  it.each(['/login?local=1', '/password-reset/key', '/share/document/share'])(
    'accepts the public screen %s',
    async (path) => {
      const auth = useAuthStore()
      auth.initialized = true
      await show(path)
      expect(document.querySelector('.teedy-login, .share-page')).not.toBeNull()
      expect(takeShellViolations()).toEqual([])
    },
  )

  it('accepts the outage screen', async () => {
    const auth = useAuthStore()
    auth.initialized = true
    auth.serverUnavailable = true
    await show('/document')
    expect(document.querySelector('.login-page .teedy-error')).not.toBeNull()
    expect(takeShellViolations()).toEqual([])
  })

  it('accepts that the shell goes at sign-out, before the document is replaced', async () => {
    const auth = signIn()
    await show('/settings')
    auth.user = null
    await flushPromises()
    expect(document.querySelector('[data-shell]')).toBeNull()
    expect(document.querySelector('.settings-hub')).not.toBeNull()
    expect(takeShellViolations()).toEqual([])
  })
})
