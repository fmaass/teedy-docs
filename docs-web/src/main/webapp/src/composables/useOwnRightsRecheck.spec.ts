import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import appRouter, { resolveNavGuard } from '../router'

// The signed-in account as the auth store knows it; fetchCurrentUser reads what the server says now.
const auth = vi.hoisted(() => ({
  state: null as unknown as { isAnonymous: boolean; isAdmin: boolean; serverUnavailable: boolean; fetchCurrentUser: () => Promise<void> },
  adminOnServer: true,
}))
vi.mock('../stores/auth', () => ({ useAuthStore: () => auth.state }))

import { useOwnRightsRecheck } from './useOwnRightsRecheck'

function metaOf(name: string) {
  const record = appRouter.getRoutes().find((r) => r.name === name)
  if (!record) throw new Error(`route ${name} not found`)
  return record.meta
}

// The app's own guard decision over the app's own route metadata, so the test leaves the page exactly
// the way the app does for anybody without the right.
async function onUsersPage() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/settings/users', name: 'settings-users', meta: metaOf('settings-users'), component: { render: () => null } },
      { path: '/documents', name: 'documents', component: { render: () => null } },
    ],
  })
  router.beforeEach((to) => resolveNavGuard(to.meta, auth.state) ?? true)
  let recheck: () => Promise<void> = async () => {}
  mount(defineComponent({ setup() { recheck = useOwnRightsRecheck(); return () => h('div') } }), {
    global: { plugins: [router] },
  })
  await router.push('/settings/users')
  await flushPromises()
  return { router, recheck: () => recheck() }
}

describe('useOwnRightsRecheck', () => {
  beforeEach(() => {
    auth.state = reactive({
      isAnonymous: false,
      isAdmin: true,
      serverUnavailable: false,
      fetchCurrentUser: vi.fn(async () => { auth.state.isAdmin = auth.adminOnServer }),
    })
  })

  it('takes somebody who lost the right off an administrator-only page', async () => {
    const { router, recheck } = await onUsersPage()
    expect(router.currentRoute.value.name).toBe('settings-users')

    auth.adminOnServer = false
    await recheck()
    await flushPromises()

    expect(auth.state.fetchCurrentUser).toHaveBeenCalled()
    expect(router.currentRoute.value.name).toBe('documents')
  })

  it('leaves an administrator where they are', async () => {
    const { router, recheck } = await onUsersPage()

    auth.adminOnServer = true
    await recheck()
    await flushPromises()

    expect(router.currentRoute.value.name).toBe('settings-users')
  })
})
