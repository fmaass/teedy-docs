import { afterEach, expect, it } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '../stores/auth'
import { storeShell } from '../shellPreference'
import AppLayout from '../views/AppLayout.vue'
import AppShell from '../views/AppShell.vue'
import NewShell from '../views/shell/NewShell.vue'
import router from './index'

afterEach(() => localStorage.clear())

async function listScreen() {
  const load = router.getRoutes().find(({ name }) => name === 'documents')!.components!.default as () => Promise<{
    default: { __name?: string }
  }>
  return (await load()).default.__name
}

it.each([
  ['old', 'DocumentList'],
  ['new', 'ShellDocumentList'],
] as const)('shows the document list of the %s shell', async (shell, screen) => {
  setActivePinia(createPinia())
  storeShell(shell)
  expect(await listScreen()).toBe(screen)
})

it.each([
  ['old', 'new', AppLayout, 'DocumentList'],
  ['new', 'old', NewShell, 'ShellDocumentList'],
] as const)('keeps the list of the %s shell on screen when another tab chooses the %s one', async (shell, other, frame, screen) => {
  setActivePinia(createPinia())
  storeShell(shell)
  const wrapper = shallowMount(AppShell)
  expect(wrapper.findComponent(frame).exists()).toBe(true)
  storeShell(other)
  expect(await listScreen()).toBe(screen)
})

// Last, because a navigation replaces the loader of the route by the screen it has loaded.
it('still opens a search by its old address', async () => {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = { anonymous: false, username: 'alice', base_functions: [] } as unknown as typeof auth.user
  auth.initialized = true
  await router.push('/document/search/invoice%20paper')
  expect(router.currentRoute.value).toMatchObject({ name: 'documents', query: { search: 'invoice paper' } })
})
