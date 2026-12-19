import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'

vi.mock('../../api/tag', async (original) => ({
  ...(await original<object>()),
  listTags: async () => ({ data: { tags: [{ id: 'car', name: 'Car', color: '#000000', parent: null }] } }),
  getTagStats: async () => ({ data: { stats: {}, subtree_stats: {} } }),
  getTagFacets: async () => ({ data: { facets: {}, subtree_facets: {}, total: 0 } }),
}))

import { i18n } from '../../i18n'
import { useTagFilterStore } from '../../stores/tagFilter'
import ShellSearch from './ShellSearch.vue'

const page = { template: '<div />' }

async function open(address: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/document', name: 'documents', component: page },
      { path: '/document/view/:id', name: 'document-view', component: page },
      { path: '/settings', name: 'settings-hub', component: page },
    ],
  })
  await router.push(address)
  const wrapper = mount(ShellSearch, {
    attachTo: document.body,
    global: {
      plugins: [router, i18n, PrimeVue, [VueQueryPlugin, { queryClient: new QueryClient() }]],
    },
  })
  await flushPromises()
  const input = wrapper.get<HTMLInputElement>('input')
  return { router, wrapper, input, tf: useTagFilterStore() }
}

/** A key pressed on `target`, as the browser delivers it; true when the page kept it for itself. */
function press(target: Element | Document, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true, composed: true, ...init })
  target.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  document.body.replaceChildren()
  localStorage.clear()
  localStorage.setItem('teedy-shell', 'new')
  setActivePinia(createPinia())
})

describe('leaving the list while the search is being typed', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('drops what the list has not searched for, also when the pause ends later', async () => {
    const { input, tf, router } = await open('/document?search=invoice')
    vi.useFakeTimers()
    await input.setValue('contract')
    await router.push('/settings')
    await vi.advanceTimersByTimeAsync(1000)
    expect([tf.searchText, tf.debouncedText]).toEqual(['invoice', 'invoice'])
    expect(router.currentRoute.value.fullPath).toBe('/settings')
  })

  it('does not pull the user back from a screen that is still loading', async () => {
    const { input, router } = await open('/document')
    vi.useFakeTimers()
    router.addRoute({
      path: '/slow',
      component: () => new Promise<typeof page>((resolve) => setTimeout(() => resolve(page), 1000)),
    })
    await input.setValue('contract')
    void router.push('/slow')
    await vi.advanceTimersByTimeAsync(2000)
    expect(router.currentRoute.value.fullPath).toBe('/slow')
  })
})

describe('the search text', () => {
  it('is the one of the document list while the list is on screen', async () => {
    const { input, tf } = await open('/document?search=invoice')
    expect(input.element.value).toBe('invoice')
    await input.setValue('contract')
    expect(tf.searchText).toBe('contract')
    tf.searchText = 'typed in the list'
    await flushPromises()
    expect(input.element.value).toBe('typed in the list')
  })

  it('is a draft of its own on another screen, and leaves the list alone until Enter', async () => {
    const { input, tf, router } = await open('/document?search=invoice')
    await router.push('/settings')
    await flushPromises()
    expect(input.element.value).toBe('')
    await input.setValue('contract')
    expect(tf.searchText).toBe('invoice')
    expect(router.currentRoute.value.fullPath).toBe('/settings')
  })
})

describe('Enter', () => {
  it('opens the list with exactly what was typed and with no earlier filter', async () => {
    const { wrapper, input, router, tf } = await open('/document?tags=car&mode=or&search=old')
    expect([...tf.selectedTagIds]).toEqual(['car'])
    await router.push('/settings')
    await input.setValue(' annual report ')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document?search=annual+report')
    expect(tf.combinedSearch).toBe('annual report')
    expect([...tf.selectedTagIds]).toEqual([])
    expect(tf.tagMode).toBe('and')
    expect(input.element.value).toContain('annual report')
  })

  it('does nothing with an empty field, and opens nothing on the list', async () => {
    const { wrapper, input, router } = await open('/settings')
    await input.setValue('   ')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/settings')
    await router.push('/document?search=a')
    const push = vi.spyOn(router, 'push')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })

  it('keeps the text and the earlier filter when the page is not left after all', async () => {
    const { wrapper, input, router, tf } = await open('/document?tags=car')
    await router.push('/document/view/1')
    router.beforeEach((to) => to.name !== 'documents')
    await input.setValue('contract')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document/view/1')
    expect(input.element.value).toBe('contract')
    expect([...tf.selectedTagIds]).toEqual(['car'])
    expect(tf.searchText).toBe('')
  })
})

describe('the slash key', () => {
  it('moves the focus into the field, with its text selected, and types nothing', async () => {
    const { input } = await open('/document?search=invoice')
    expect(press(document.body)).toBe(true)
    expect(document.activeElement).toBe(input.element)
    expect([input.element.selectionStart, input.element.selectionEnd]).toEqual([0, 7])
    // Now it is an ordinary character.
    expect(press(input.element)).toBe(false)
  })

  it('works from a button and from a checkbox, which take no text', async () => {
    const { input } = await open('/settings')
    for (const html of ['<button>x</button>', '<input type="checkbox">', '<a href="#">x</a>']) {
      const host = document.createElement('div')
      host.innerHTML = html
      document.body.append(host)
      ;(host.firstElementChild as HTMLElement).focus()
      expect(press(host.firstElementChild!), html).toBe(true)
      expect(document.activeElement, html).toBe(input.element)
      input.element.blur()
    }
  })

  it.each([
    '<input>',
    '<input type="search">',
    '<input type="number">',
    '<textarea></textarea>',
    '<select></select>',
    '<div contenteditable="true"><p><b class="at">x</b></p></div>',
    '<div contenteditable=""></div>',
    '<span role="combobox" tabindex="0"></span>',
    '<ul role="listbox" tabindex="0"></ul>',
    '<ul role="menu" tabindex="0"><li class="at">x</li></ul>',
  ])('belongs to %s when that has the focus', async (html) => {
    const { input } = await open('/settings')
    const host = document.createElement('div')
    host.innerHTML = html
    document.body.append(host)
    expect(press(host.querySelector('.at') ?? host.firstElementChild!)).toBe(false)
    expect(document.activeElement).not.toBe(input.element)
  })

  it('stays away from an open dialog, a shortcut, a handled key, and other keys', async () => {
    const { input } = await open('/settings')
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { key: 'a' }]) {
      expect(press(document.body, init), JSON.stringify(init)).toBe(false)
    }
    expect(document.activeElement).not.toBe(input.element)

    const button = document.createElement('button')
    button.addEventListener('keydown', (event) => event.preventDefault())
    document.body.append(button)
    press(button)
    expect(document.activeElement).not.toBe(input.element)

    const dialog = document.createElement('div')
    dialog.setAttribute('aria-modal', 'true')
    document.body.append(dialog)
    expect(press(document.body)).toBe(false)
    dialog.remove()
    // On a German keyboard the slash is typed with Shift.
    expect(press(document.body, { shiftKey: true })).toBe(true)
  })

  it('is given back when the bar goes', async () => {
    const { wrapper } = await open('/settings')
    wrapper.unmount()
    expect(press(document.body)).toBe(false)
  })
})
