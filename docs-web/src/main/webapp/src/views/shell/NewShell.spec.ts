import { beforeEach, describe, expect, it } from 'vitest'
import { shallowMount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '../../i18n'
import NewShell from './NewShell.vue'

describe('NewShell', () => {
  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
  })

  it('marks the document for as long as it is on screen', () => {
    const isMarked = () => document.documentElement.classList.contains('new-shell')
    expect(isMarked()).toBe(false)
    const wrapper = shallowMount(NewShell, { global: { plugins: [i18n], stubs: { RouterView: true } } })
    expect(isMarked()).toBe(true)
    wrapper.unmount()
    expect(isMarked()).toBe(false)
  })
})
