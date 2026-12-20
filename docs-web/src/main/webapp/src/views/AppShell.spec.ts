import { beforeEach, describe, expect, it, vi } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { forgetPageShell } from '../shellPreference'
import AppShell from './AppShell.vue'
import AppLayout from './AppLayout.vue'
import NewShell from './shell/NewShell.vue'

const selected = () => {
  const wrapper = shallowMount(AppShell)
  return { old: wrapper.findComponent(AppLayout).exists(), new: wrapper.findComponent(NewShell).exists() }
}

describe('AppShell', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('renders the old shell unless exactly "new" is stored', () => {
    expect(selected()).toEqual({ old: true, new: false })
    localStorage.setItem('teedy-shell', 'New')
    expect(selected()).toEqual({ old: true, new: false })
    forgetPageShell() // the next page
    localStorage.setItem('teedy-shell', 'new')
    expect(selected()).toEqual({ old: false, new: true })
  })

  it('keeps the shell it started with when the preference changes underneath it', async () => {
    const wrapper = shallowMount(AppShell)
    localStorage.setItem('teedy-shell', 'new')
    wrapper.vm.$forceUpdate()
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(AppLayout).exists()).toBe(true)
  })
})
