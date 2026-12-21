import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createWebHashHistory, type Router } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ConfirmDialog from 'primevue/confirmdialog'
import ConfirmationService from 'primevue/confirmationservice'
import Select from 'primevue/select'
import Toast from 'primevue/toast'
import ToastService from 'primevue/toastservice'
import Tooltip from 'primevue/tooltip'

vi.mock('../../../api/client', async () => ({ default: (await import('../../../testing/documentServer')).client }))
const saved = vi.hoisted(() => vi.fn())
vi.mock('../../../utils/download', async (original) => ({ ...(await original<object>()), triggerBlobDownload: saved }))

import BulkActionBar from '../../../components/BulkActionBar.vue'
import DocumentSlideOver from '../../../components/DocumentSlideOver.vue'
import TagQuickMenu from '../../../components/TagQuickMenu.vue'
import { i18n } from '../../../i18n'
import { useAuthStore } from '../../../stores/auth'
import { documentServer as server } from '../../../testing/documentServer'
import ShellDocumentList from './ShellDocumentList.vue'
import { LIST_LAYOUTS, type ListLayout } from './useDocumentListState'

// The whole list on top of an API that is kept in memory.

// jsdom has no layout; the tag menu and the quick view only watch their own size.
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const LAYOUT_KEY = 'teedy_document_view_mode'
const PAGE_SIZE_KEY = 'teedy_document_page_size'

let wrapper: VueWrapper
let router: Router
let client: QueryClient

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('teedy-shell', 'new')
  setActivePinia(createPinia())
  saved.mockReset()
  server.reset(['Übungsleitervertrag', 'Invoice for paper', 'Accident report'])
})
afterEach(() => {
  vi.useRealTimers()
})

async function open(address = '/document') {
  const auth = useAuthStore()
  auth.user = {
    anonymous: false,
    username: 'alice',
    base_functions: [],
    storage_quota: 1_000_000,
    storage_current: 0,
  } as unknown as typeof auth.user
  const screen = (name: string, path: string) => ({ name, path, component: { template: `<p>${name}</p>` } })
  router = createRouter({
    history: createWebHashHistory(),
    routes: [
      { path: '/document', name: 'documents', component: ShellDocumentList },
      screen('document-add', '/document/add'),
      screen('document-view', '/document/view/:id'),
      screen('document-edit', '/document/edit/:id'),
      screen('anything', '/:rest(.*)'),
    ],
  })
  await router.push(address)
  // A document that was read stays in use for a while, as in the app.
  client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } })
  wrapper = mount(
    { components: { ConfirmDialog, Toast }, template: '<RouterView /><ConfirmDialog /><Toast />' },
    {
      attachTo: document.body,
      global: {
        plugins: [router, i18n, PrimeVue, ConfirmationService, ToastService, [VueQueryPlugin, { queryClient: client }]],
        directives: { tooltip: Tooltip },
      },
    },
  )
  await settled()
}

/** Waits until nothing is asked of the server any more and the screen has followed. */
async function settled() {
  await flushPromises()
  await vi.waitFor(() => expect(client.isFetching()).toBe(0))
  await flushPromises()
}

const TITLES = { list: 'a.doc-title', compact: 'a.doc-title', gallery: '.card-title' }
const layoutNow = (): ListLayout =>
  wrapper.find('.doc-gallery').exists() ? 'gallery' : wrapper.find('.doc-compact').exists() ? 'compact' : 'list'
const titles = () => wrapper.findAll(TITLES[layoutNow()]).map((title) => title.text())
const entry = (title: string) =>
  wrapper.findAll('tbody tr, .doc-line, .doc-card').find((candidate) => candidate.text().includes(title))!
const link = (title: string) => entry(title).get('a.doc-title, a.card-open')
const box = (title: string) => entry(title).get<HTMLInputElement>('input[type="checkbox"]')
const tick = async (title: string) => {
  await box(title).setValue(!box(title).element.checked)
  await flushPromises()
}
const ticked = () =>
  wrapper
    .findAll('tbody tr, .doc-line, .doc-card')
    .filter((candidate) => candidate.get<HTMLInputElement>('input[type="checkbox"]').element.checked)
    .map((candidate) => candidate.get(TITLES[layoutNow()]).text())
const selectedCount = () => (wrapper.find('.bulk-count').exists() ? wrapper.get('.bulk-count').text() : 'none')
const bar = () => wrapper.getComponent(BulkActionBar)
const toasts = () => [...document.querySelectorAll('.p-toast-message-text')].map((toast) => toast.textContent)
const quickView = () => wrapper.getComponent(DocumentSlideOver)
async function changeLayout(layout: string) {
  await wrapper.findAll('.view-mode-toggle button').find((button) => button.text() === layout)!.trigger('click')
  await flushPromises()
}
async function choose(select: string, value: unknown) {
  wrapper.findAllComponents(Select).find((candidate) => candidate.classes(select))!.vm.$emit('update:modelValue', value)
  await settled()
}
/** Answers the question on the screen with the button that goes on. */
async function confirm() {
  await vi.waitFor(() => expect(document.querySelector('.p-confirmdialog-accept-button')).not.toBeNull())
  document.querySelector<HTMLElement>('.p-confirmdialog-accept-button')!.click()
  await settled()
}

describe.each(LIST_LAYOUTS)('layout %s', (layout) => {
  beforeEach(async () => {
    localStorage.setItem(LAYOUT_KEY, layout)
    await open()
    expect(layoutNow()).toBe(layout)
  })

  it('shows the newest document first', () => {
    expect(titles()).toEqual(['Accident report', 'Invoice for paper', 'Übungsleitervertrag'])
  })

  it('sorts by title and by date in both directions', async () => {
    // Four different orders, so that none can pass for another.
    server.reset(['Beta', 'Alpha', 'Gamma'])
    await client.invalidateQueries()
    expect(titles()).toEqual(['Gamma', 'Alpha', 'Beta'])
    await choose('sort-select', 'title:1')
    expect(titles()).toEqual(['Alpha', 'Beta', 'Gamma'])
    await choose('sort-select', 'title:-1')
    expect(titles()).toEqual(['Gamma', 'Beta', 'Alpha'])
    await choose('sort-select', 'create_date:1')
    expect(titles()).toEqual(['Beta', 'Alpha', 'Gamma'])
    await choose('sort-select', 'create_date:-1')
    expect(titles()).toEqual(['Gamma', 'Alpha', 'Beta'])
  })

  it('narrows while a part of a word is typed, without Enter', async () => {
    await wrapper.get('.search-input').setValue('Übungsleit')
    await vi.waitFor(() => expect(titles()).toEqual(['Übungsleitervertrag']))
    expect(router.currentRoute.value.query).toEqual({ search: 'Übungsleit' })
  })

  it('filters the loaded page by any part of the title', async () => {
    await wrapper.get('.quick-filter-input').setValue(' leiterVER ')
    expect(titles()).toEqual(['Übungsleitervertrag'])
    expect(wrapper.get('.quick-filter-count').text()).toBe('1 of 3 shown')
    expect(server.listRequests()).toHaveLength(1)
    // Plain text, not a pattern.
    await wrapper.get('.quick-filter-input').setValue('.')
    expect(titles()).toEqual([])
    expect(wrapper.get('.quick-filter-count').text()).toBe('0 of 3 shown')
  })

  it('selects with the box of each document and clears the selection', async () => {
    await tick('Invoice for paper')
    await tick('Accident report')
    expect(selectedCount()).toBe('2 selected')
    await tick('Accident report')
    expect(ticked()).toEqual(['Invoice for paper'])
    bar().vm.$emit('clear')
    await flushPromises()
    expect(ticked()).toEqual([])
    expect(selectedCount()).toBe('none')
  })

  it('selects exactly the shown documents with one box', async () => {
    const all = () => wrapper.get<HTMLInputElement>('thead input[type="checkbox"], .select-all input')
    await tick('Accident report')
    await wrapper.get('.quick-filter-input').setValue('vo')
    await all().setValue(true)
    await flushPromises()
    expect(all().element.checked).toBe(true)
    await wrapper.get('.quick-filter-input').setValue('')
    expect(ticked()).toEqual(['Invoice for paper'])

    await tick('Accident report')
    await wrapper.get('.quick-filter-input').setValue('vo')
    await all().setValue(false)
    await flushPromises()
    await wrapper.get('.quick-filter-input').setValue('')
    expect(ticked()).toEqual([])
  })

  it('keeps a ticked document that the title filter hides, says so, and acts on it', async () => {
    await tick('Accident report')
    await tick('Invoice for paper')
    expect(wrapper.get('.bulk-bar').text()).not.toContain('Hidden by the title filter')
    await wrapper.get('.quick-filter-input').setValue('vo')
    expect(selectedCount()).toBe('2 selected')
    expect(wrapper.get('.bulk-bar').text()).toContain('Hidden by the title filter: 1')
    await tick('Invoice for paper')
    await tick('Invoice for paper')
    expect(selectedCount()).toBe('2 selected')

    bar().vm.$emit('setLanguage', 'fra')
    await vi.waitFor(() => expect(server.documents.map(({ language }) => language)).toEqual(['deu', 'fra', 'fra']))
    await vi.waitFor(() => expect(selectedCount()).toBe('none'))
    await settled()

    await tick('Accident report')
    await tick('Invoice for paper')
    await wrapper.get('.quick-filter-input').setValue('vo')
    bar().vm.$emit('delete')
    await vi.waitFor(() =>
      expect(document.querySelector('.p-confirmdialog')?.textContent).toContain('Hidden by the title filter: 1'),
    )
    expect(document.querySelector('.p-confirmdialog')!.textContent).toContain('Delete 2 document(s)?')
    await confirm()
    await vi.waitFor(() => expect([...server.deleted].sort()).toEqual(['doc-1', 'doc-2']))
  })

  it('moves and selects with the keys', async () => {
    link('Accident report').element.focus()
    await link('Accident report').trigger('keydown', { key: ' ' })
    await link('Accident report').trigger('keydown', { key: 'End' })
    expect(document.activeElement).toBe(link('Übungsleitervertrag').element)
    await link('Übungsleitervertrag').trigger('keydown', { key: ' ' })
    expect(ticked()).toEqual(['Accident report', 'Übungsleitervertrag'])
  })

  it('deletes the selected documents after a question and refreshes the trash', async () => {
    const refreshed = vi.spyOn(client, 'invalidateQueries')
    await tick('Invoice for paper')
    await tick('Accident report')
    bar().vm.$emit('delete')
    await flushPromises()
    expect(server.deleted).toEqual([])
    expect(document.querySelector('.p-confirmdialog')!.textContent).toContain('Delete 2 document(s)?')
    await confirm()
    await vi.waitFor(() => expect(titles()).toEqual(['Übungsleitervertrag']))
    expect([...server.deleted].sort()).toEqual(['doc-1', 'doc-2'])
    expect(selectedCount()).toBe('none')
    expect(refreshed.mock.calls.map(([filter]) => filter?.queryKey?.[0])).toContain('trash')
  })

  it('keeps a tag added by right click when another one is added to the selection', async () => {
    await tick('Invoice for paper')
    await link('Invoice for paper').trigger('contextmenu')
    wrapper.getComponent(TagQuickMenu).vm.$emit('addTag', 'x')
    await settled()
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(server.tagsOf('doc-1')).toContain('y'))
    expect(server.tagsOf('doc-1')).toEqual(['x', 'y'])
  })

  it('keeps it also when the second tag comes before the first is answered', async () => {
    await tick('Invoice for paper')
    await link('Invoice for paper').trigger('contextmenu')
    let release = () => {}
    server.pause = (call) =>
      call === 'POST /document/doc-1' && !server.tagsOf('doc-1').length
        ? new Promise((resolve) => (release = resolve))
        : undefined
    wrapper.getComponent(TagQuickMenu).vm.$emit('addTag', 'x')
    await flushPromises()
    bar().vm.$emit('addTag', 'y')
    await flushPromises()
    expect(server.tagsOf('doc-1')).toEqual([])
    release()
    await vi.waitFor(() => expect(server.tagsOf('doc-1')).toEqual(['x', 'y']))
  })

  it('opens the quick view with a click and the document with a double click', async () => {
    vi.useFakeTimers()
    await link('Invoice for paper').trigger('click')
    await vi.advanceTimersByTimeAsync(240)
    expect(quickView().props('visible')).toBe(false)
    await vi.advanceTimersByTimeAsync(20)
    expect(quickView().props('visible')).toBe(true)
    expect(quickView().props('document')).toMatchObject({ id: 'doc-1' })

    // The code of the document screen may take longer to load than a double click is waited for.
    router.beforeResolve(() => new Promise((resolve) => setTimeout(() => resolve(true), 600)))
    await link('Accident report').trigger('click')
    await link('Accident report').trigger('click')
    await link('Accident report').trigger('dblclick')
    await vi.advanceTimersByTimeAsync(400)
    expect(quickView().props('visible')).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    expect(router.currentRoute.value.fullPath).toBe('/document/view/doc-2')
    expect(server.calls('GET /document/doc-2')).toEqual([])
  })

  it('leaves a click with Ctrl and a right click with Shift to the browser', async () => {
    const clicked = new MouseEvent('click', { ctrlKey: true, bubbles: true, cancelable: true })
    const onTitle = vi.fn((event: Event) => {
      expect(event.defaultPrevented).toBe(false)
      event.preventDefault() // jsdom cannot open a tab
    })
    document.addEventListener('click', onTitle, { once: true })
    link('Invoice for paper').element.dispatchEvent(clicked)
    expect(onTitle).toHaveBeenCalled()

    const menu = new MouseEvent('contextmenu', { shiftKey: true, bubbles: true, cancelable: true })
    link('Invoice for paper').element.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(false)
    expect(wrapper.getComponent(TagQuickMenu).props('document')).toBeNull()
  })

  it('has a Tab stop on every box, star and title', () => {
    for (const title of titles()) {
      for (const stop of ['input[type="checkbox"]', '.favorite-star', 'a[href]']) {
        expect(entry(title).get(stop).attributes('tabindex') ?? '0', `${title} ${stop}`).toBe('0')
      }
    }
  })
})

describe('changing the layout', () => {
  it('keeps the selection and the order and remembers the layout', async () => {
    await open()
    await choose('sort-select', 'title:-1')
    await tick('Invoice for paper')
    for (const [label, layout] of [['Compact', 'compact'], ['Gallery', 'gallery'], ['List', 'list']]) {
      await changeLayout(label)
      expect(layoutNow()).toBe(layout)
      expect(localStorage.getItem(LAYOUT_KEY)).toBe(layout)
      expect(ticked()).toEqual(['Invoice for paper'])
      expect(titles()[0]).toBe('Übungsleitervertrag')
    }
    expect(server.listRequests()).toHaveLength(2)
  })

  it('shows the table for a stored value it does not know', async () => {
    localStorage.setItem(LAYOUT_KEY, 'tiles')
    await open()
    expect(layoutNow()).toBe('list')
  })
})

describe('the table', () => {
  it('sorts with a click on the header, from the first page on', async () => {
    server.reset(Array.from({ length: 25 }, (_, index) => `Letter ${String(index).padStart(2, '0')}`))
    await open()
    await wrapper.get('.p-paginator-next').trigger('click')
    await settled()
    expect(server.listRequests().at(-1)).toMatchObject({ offset: 20 })
    const header = wrapper.findAll('th').find((cell) => cell.text() === 'Title')!
    await header.trigger('click')
    await settled()
    expect(server.listRequests().at(-1)).toMatchObject({ offset: 0, sort_column: 1, asc: true })
    expect(titles()[0]).toBe('Letter 00')
    await header.trigger('click')
    await settled()
    expect(titles()[0]).toBe('Letter 24')
  })
})

describe('the compact layout', () => {
  beforeEach(() => localStorage.setItem(LAYOUT_KEY, 'compact'))

  it('tells language, files, date, tags and the waiting step of a document and shows no picture', async () => {
    Object.assign(server.documents[1], {
      active_route: true,
      current_step_name: 'Check the amount',
      tags: ['Alpha', 'Beta', 'Gamma', 'Delta'].map((name) => ({ id: name, name, color: '#333333' })),
    })
    await open()
    const line = entry('Invoice for paper')
    expect(line.get('.line-language').text()).toBe('German')
    expect(line.get('.line-files').text()).toBe('2 files')
    expect(line.get('.line-date').text()).toMatch(/2026/)
    expect(line.get('.wf-awaiting').text()).toBe('Awaiting your action')
    await line.get('.wf-awaiting').trigger('mouseenter')
    await vi.waitFor(() => expect(document.querySelector('.p-tooltip-text')?.textContent).toBe('Check the amount'))
    expect(line.findAll('.teedy-tag').map((tag) => tag.text())).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(line.get('.tag-overflow').text()).toContain('1')
    expect(line.find('img').exists()).toBe(false)
    expect(entry('Accident report').find('.wf-awaiting').exists()).toBe(false)
  })

  it('opens the quick view from anywhere on the line but not from its controls', async () => {
    Object.assign(server.documents[1], { tags: [{ id: 'x', name: 'Xylophone', color: '#884422' }] })
    await open()
    vi.useFakeTimers()
    const line = entry('Invoice for paper')
    await line.get('input[type="checkbox"]').trigger('click')
    await line.get('.favorite-star').trigger('click')
    await line.get('.teedy-tag').trigger('click')
    await vi.advanceTimersByTimeAsync(300)
    expect(quickView().props('visible')).toBe(false)
    expect(router.currentRoute.value.query.tags).toBe('x')
    await entry('Invoice for paper').get('.line-date').trigger('click')
    await vi.advanceTimersByTimeAsync(300)
    expect(quickView().props('visible')).toBe(true)
  })
})

describe('the gallery', () => {
  it('opens the document with one click on its picture', async () => {
    localStorage.setItem(LAYOUT_KEY, 'gallery')
    await open('/document?search=invoice')
    await entry('Invoice for paper').get('.card-thumb').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document/view/doc-1')
    expect(window.history.state).toMatchObject({ returnTo: '/document?search=invoice', filterLabel: '"invoice"' })
  })
})

describe('filters and pages', () => {
  it.each([
    ['favorites=me', { favorites: 'me' }],
    ['workflow=me', { 'search[searchworkflow]': 'me' }],
  ])('applies %s from the address', async (query, asked) => {
    await open(`/document?${query}`)
    expect(server.listRequests()).toEqual([expect.objectContaining(asked)])
  })

  it('writes both switches into the address and back out', async () => {
    await open('/document?search=in')
    const [workflow, favorites] = wrapper.findAll('.wf-filter-row .p-togglebutton')
    await workflow.trigger('click')
    await settled()
    await favorites.trigger('click')
    await settled()
    expect(router.currentRoute.value.query).toEqual({ search: 'in', workflow: 'me', favorites: 'me' })
    expect(wrapper.text()).toContain('No documents match')
    expect(wrapper.text()).not.toContain('Add your first document')
    await workflow.trigger('click')
    await settled()
    expect(router.currentRoute.value.query).toEqual({ search: 'in', favorites: 'me' })
  })

  it('shows the tags of the filter, what else is related, the number found and a way to clear it all', async () => {
    const tag = (id: string, name: string) => ({ id, name, color: '#333333' })
    server.documents[0].tags = [tag('x', 'Xylophone')]
    server.documents[1].tags = [tag('x', 'Xylophone'), tag('y', 'Yoga')]
    await open('/document?tags=x')
    expect(titles()).toEqual(['Invoice for paper', 'Übungsleitervertrag'])
    expect(wrapper.get('.doc-count').text()).toContain('2')
    expect(wrapper.findAll('.active-chip').map((chip) => chip.text())).toEqual(['Xylophone'])
    await wrapper.get('.related-pill').trigger('click')
    await settled()
    expect(titles()).toEqual(['Invoice for paper'])
    expect(server.listRequests().at(-1)).toMatchObject({ 'search[tagMode]': 'and' })

    await router.push('/document?exclude=y')
    await settled()
    expect(titles()).toEqual(['Accident report', 'Übungsleitervertrag'])
    expect(wrapper.get('.excluded-chip').text()).toBe('Yoga')
    await wrapper.get('.excluded-chip .p-chip-remove-icon').trigger('click')
    await settled()
    expect(titles()).toHaveLength(3)

    await wrapper.get('.search-input').setValue('tag:stretching')
    await vi.waitFor(() => expect(wrapper.get('.synonym-hint').text()).toContain('Yoga'))
    await settled()
    expect(titles()).toEqual([])
    await wrapper.findAll('.search-row button').find((button) => button.text() === 'Clear')!.trigger('click')
    await settled()
    expect(titles()).toHaveLength(3)
    expect(router.currentRoute.value.query).toEqual({})
  })

  it('removes wrong values of both switches when there is no other filter', async () => {
    await open('/document?workflow=you&favorites=all')
    expect(router.currentRoute.value.query).toEqual({})
  })

  it('removes wrong values of both switches and keeps the rest', async () => {
    await open('/document?workflow=you&favorites=all&search=in')
    expect(router.currentRoute.value.query).toEqual({ search: 'in' })
    expect(server.listRequests().at(-1)).toMatchObject({ search: 'in', favorites: undefined })
  })

  // One case per change: walking all of them in a single case outran the 5 s timeout on a loaded machine.
  // Each case still mounts a list of 45 documents, which takes about 2 s on an idle one.
  const LIST_TIMEOUT = 15_000
  it.each<[string, () => Promise<unknown>]>([
    ['the first filter', () => wrapper.findAll('.wf-filter-row .p-togglebutton')[0].trigger('click')],
    ['the second filter', () => wrapper.findAll('.wf-filter-row .p-togglebutton')[1].trigger('click')],
    ['the order', () => choose('sort-select', 'title:1')],
    ['the page size', () => choose('per-page-select', 10)],
    [
      'the search',
      async () => {
        await wrapper.get('.search-input').setValue('letter')
        await vi.waitFor(() => expect(server.listRequests().at(-1)).toMatchObject({ search: 'letter' }))
      },
    ],
  ])('goes back to the first page when %s changes', async (_, change) => {
    server.reset(Array.from({ length: 45 }, (_, index) => `Letter ${index}`))
    server.documents.forEach((document) => (document.favorite = true))
    await open()
    await wrapper.get('.p-paginator-next').trigger('click')
    await settled()
    expect(server.listRequests().at(-1)!.offset).toBeGreaterThan(0)
    const before = server.listRequests().length
    await change()
    await settled()
    expect(server.listRequests().slice(before)).toEqual([expect.objectContaining({ offset: 0 })])
  }, LIST_TIMEOUT)

  it('keeps a chosen page size for the next visit', async () => {
    server.reset(Array.from({ length: 45 }, (_, index) => `Letter ${index}`))
    await open()
    await choose('per-page-select', 10)
    await settled()
    expect(localStorage.getItem(PAGE_SIZE_KEY)).toBe('10')
  }, LIST_TIMEOUT)

  it('empties the title filter and drops what has left the page when a new result arrives', async () => {
    await open()
    await tick('Invoice for paper')
    await tick('Accident report')
    await wrapper.get('.quick-filter-input').setValue('paper')
    await wrapper.get('.search-input').setValue('invoice')
    await vi.waitFor(() => expect(selectedCount()).toBe('1 selected'))
    expect(wrapper.get<HTMLInputElement>('.quick-filter-input').element.value).toBe('')
    await wrapper.get('.search-input').setValue('')
    await vi.waitFor(() => expect(titles()).toHaveLength(3))
    expect(ticked()).toEqual(['Invoice for paper'])
  })

  it('moves to the last page with documents when the last one is emptied', async () => {
    server.reset(Array.from({ length: 11 }, (_, index) => `Letter ${index}`))
    localStorage.setItem(PAGE_SIZE_KEY, '10')
    await open()
    await wrapper.get('.p-paginator-next').trigger('click')
    await settled()
    await tick('Letter 0')
    bar().vm.$emit('delete')
    await confirm()
    await vi.waitFor(() => expect(titles()).toHaveLength(10))
    expect(wrapper.find('.p-paginator').exists()).toBe(false)
  })

  it('corrects a stored page size that is not offered', async () => {
    localStorage.setItem(PAGE_SIZE_KEY, '7')
    await open()
    expect(server.listRequests()[0].limit).toBe(10)
  })

  it('keeps the old documents on the screen while the next ones load', async () => {
    await open()
    let release = () => {}
    server.pause = () => new Promise((resolve) => (release = resolve))
    wrapper.findAllComponents(Select).find((select) => select.classes('sort-select'))!.vm.$emit('update:modelValue', 'title:-1')
    await flushPromises()
    expect(server.listRequests()).toHaveLength(2)
    expect(titles()[0]).toBe('Accident report')
    release()
    await vi.waitFor(() => expect(titles()[0]).toBe('Übungsleitervertrag'))
  })

  it('gives up a search that a newer one has overtaken', async () => {
    await open()
    server.pause = () => new Promise(() => {})
    const asked = (search: string) => server.requests.find(({ params }) => params.search === search)
    await wrapper.get('.search-input').setValue('invo')
    await vi.waitFor(() => expect(asked('invo')?.signal?.aborted).toBe(false))
    await wrapper.get('.search-input').setValue('acci')
    await vi.waitFor(() => expect(asked('acci')?.signal?.aborted).toBe(false))
    expect(asked('invo')!.signal!.aborted).toBe(true)
  })

  it('offers to try again when the list cannot be loaded', async () => {
    server.refuses = (call) => call === 'GET /document/list'
    await open()
    expect(wrapper.find('.quick-filter-row').exists()).toBe(false)
    server.refuses = () => false
    await wrapper.findAll('button').find((button) => button.text() === 'Retry')!.trigger('click')
    await settled()
    expect(titles()).toHaveLength(3)
  })

  it('offers to add a document when there is none', async () => {
    server.reset()
    await open()
    await wrapper.findAll('button').find((button) => button.text() === 'Add your first document')!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('document-add')
  })
})

describe('the quick view', () => {
  async function look(title = 'Invoice for paper') {
    await link(title).trigger('click')
    await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ title }))
  }

  it('opens the document with the way back to the filtered list', async () => {
    await open('/document?search=invoice')
    await look()
    quickView().vm.$emit('openFullView')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document/view/doc-1')
    expect(window.history.state).toMatchObject({ returnTo: '/document?search=invoice', filterLabel: '"invoice"' })
  })

  it('tells what the document is and which files it has', async () => {
    Object.assign(server.documents[1], { description: 'For the copier', file_id: 'main', files: [{ id: 'f', name: 'scan.pdf', size: 2048 }] })
    await open()
    await look()
    const view = () => document.querySelector('.slide-over-body')!
    await vi.waitFor(() => expect(view()).not.toBeNull())
    expect(view().querySelector('.slide-preview')).not.toBeNull()
    for (const text of ['For the copier', 'German', '2026', 'alice']) expect(view().textContent).toContain(text)
    const files = [...view().querySelectorAll<HTMLElement>('[role="tab"]')].at(-1)!
    files.click()
    await flushPromises()
    expect(view().querySelector('.slide-file-card')!.textContent).toContain('scan.pdf')
    expect(view().querySelector('.file-dl-btn')!.getAttribute('href')).toContain('/file/f/data')
  })

  it('opens the document for editing', async () => {
    await open()
    await look()
    quickView().vm.$emit('editDocument', 'doc-1')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe('/document/edit/doc-1')
  })

  it('adds and removes a tag, and a bulk tag right after keeps it', async () => {
    await open()
    await tick('Invoice for paper')
    await look()
    quickView().vm.$emit('addTag', 'x')
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(server.tagsOf('doc-1')).toEqual(['x', 'y']))
    await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ tags: [{ id: 'x' }, { id: 'y' }] }))
    await settled()
    quickView().vm.$emit('removeTag', 'x')
    await vi.waitFor(() => expect(server.tagsOf('doc-1')).not.toContain('x'))
  })

  it('deletes the document after a question', async () => {
    await open()
    await look()
    quickView().vm.$emit('deleteDocument', 'doc-1')
    await confirm()
    await vi.waitFor(() => expect(titles()).toEqual(['Accident report', 'Übungsleitervertrag']))
    expect(server.deleted).toEqual(['doc-1'])
    expect(quickView().props('visible')).toBe(false)
    expect(server.calls('GET /document/doc-1')).toHaveLength(1)
  })

  it('closes with a message when the document cannot be loaded', async () => {
    await open()
    server.refuses = (call) => call === 'GET /document/doc-1'
    await link('Invoice for paper').trigger('click')
    await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('Failed to load')]))
    expect(quickView().props('visible')).toBe(false)
  })
})

describe('actions on the selection', () => {
  beforeEach(async () => {
    await open()
    await tick('Invoice for paper')
    await tick('Accident report')
  })

  it('sets the language and leaves the tags', async () => {
    server.documents[1].tags = [{ id: 'x', name: 'Xylophone', color: '#884422' }]
    bar().vm.$emit('setLanguage', 'fra')
    await vi.waitFor(() => expect(selectedCount()).toBe('none'))
    expect(server.documents.map(({ language }) => language)).toEqual(['deu', 'fra', 'fra'])
    expect(server.tagsOf('doc-1')).toEqual(['x'])
    expect(toasts()).toEqual([expect.stringContaining('2 document(s) updated')])
  })

  it('goes on after a failure and says how many failed', async () => {
    server.refuses = (call) => call === 'POST /document/doc-2'
    bar().vm.$emit('setLanguage', 'fra')
    await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('1 succeeded, 1 failed')]))
    expect(server.documents[1].language).toBe('fra')
  })

  it('shows its progress and does not start twice', async () => {
    let release = () => {}
    server.pause = (call) => (call.startsWith('POST') ? new Promise((resolve) => (release = resolve)) : undefined)
    bar().vm.$emit('setLanguage', 'fra')
    bar().vm.$emit('setLanguage', 'eng')
    await flushPromises()
    expect(bar().props('progress')).toEqual([0, 2])
    release()
    await flushPromises()
    expect(bar().props('progress')).toEqual([1, 2])
    release()
    await settled()
    expect(server.calls('POST')).toHaveLength(2)
  })

  it('counts a document that cannot be read again as failed and writes nothing to it', async () => {
    server.refuses = (call) => call === 'GET /document/doc-2'
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('1 succeeded, 1 failed')]))
    expect(server.calls('POST')).toEqual(['POST /document/doc-1'])
  })

  it('downloads the files of all in one archive', async () => {
    bar().vm.$emit('download')
    await vi.waitFor(() => expect(saved).toHaveBeenCalledWith(expect.any(Blob), 'documents.zip'))
    const zip = server.requests.find(({ call }) => call === 'POST /file/zip')!.body as URLSearchParams
    expect(zip.getAll('files').sort()).toEqual(['doc-1-file-0', 'doc-1-file-1', 'doc-2-file-0', 'doc-2-file-1', 'doc-2-file-2'])
  })

  it('says so when there is nothing to download or it fails', async () => {
    server.refuses = (call) => call === 'POST /file/zip'
    bar().vm.$emit('download')
    await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('Could not download')]))
    server.documents.forEach((document) => (document.file_count = 0))
    bar().vm.$emit('download')
    await vi.waitFor(() => expect(toasts()).toHaveLength(2))
    expect(toasts()[1]).toContain('have no files to download')
    expect(saved).not.toHaveBeenCalled()
  })

  it('duplicates what fits into the quota', async () => {
    useAuthStore().user!.storage_quota = 500
    bar().vm.$emit('duplicate')
    await vi.waitFor(() => expect(server.documents).toHaveLength(5))
  })

  it('explains why a copy does not fit and makes none', async () => {
    useAuthStore().user!.storage_quota = 499
    bar().vm.$emit('duplicate')
    await vi.waitFor(() => expect(document.querySelector('.p-confirmdialog')).not.toBeNull())
    expect(document.querySelector('.p-confirmdialog')!.textContent).toContain('storage quota')
    expect(server.documents).toHaveLength(3)
    expect(selectedCount()).toBe('2 selected')
  })

  it('lets the server decide about the quota when the sizes cannot be read', async () => {
    server.refuses = (call) => call === 'GET /file/list'
    bar().vm.$emit('duplicate')
    await vi.waitFor(() => expect(server.documents).toHaveLength(5))
  })

  it('opens the reduction of tags for the selection as it was then', async () => {
    bar().vm.$emit('reduceTags')
    await flushPromises()
    const dialog = wrapper.getComponent({ name: 'TagReductionDialog' })
    await tick('Accident report')
    expect(dialog.props('documents')).toEqual([
      { id: 'doc-2', title: 'Accident report' },
      { id: 'doc-1', title: 'Invoice for paper' },
    ])
    const before = server.listRequests().length
    dialog.vm.$emit('reduced', { count: 0 })
    await settled()
    expect(server.listRequests()).toHaveLength(before)
    dialog.vm.$emit('reduced', { count: 1 })
    await settled()
    expect(server.listRequests()).toHaveLength(before + 1)
    dialog.vm.$emit('close')
    await flushPromises()
    expect(wrapper.findComponent({ name: 'TagReductionDialog' }).exists()).toBe(false)
  })
})

// Every write names the title, the language and all tags of a document, and it takes time. Nothing that was
// chosen or changed meanwhile may be lost or hit by it.
describe('actions while something else changes', () => {
  const TAG = (id: string) => ({ id, name: id, color: '#333333' })
  /** Holds back the requests it names until it is told to let them go. */
  function hold(...calls: string[]) {
    const waiting: Array<() => void> = []
    server.pause = (call) => (calls.includes(call) ? new Promise((resolve) => waiting.push(resolve)) : undefined)
    return {
      reached: () => vi.waitFor(() => expect(waiting).not.toHaveLength(0)),
      letGo: () => {
        server.pause = () => undefined
        waiting.forEach((resolve) => resolve())
      },
    }
  }

  it.each(['setLanguage', 'addTag'])('%s keeps a title and tags that somebody else has changed', async (action) => {
    await open()
    await tick('Invoice for paper')
    Object.assign(server.documents[1], { title: 'Invoice for ink', tags: [TAG('x')] })
    bar().vm.$emit(action, action === 'addTag' ? 'y' : 'fra')
    await vi.waitFor(() => expect(titles()).toContain('Invoice for ink'))
    expect(server.tagsOf('doc-1')).toEqual(action === 'addTag' ? ['x', 'y'] : ['x'])
  })

  it('tags a document that has been pushed off the page meanwhile', async () => {
    localStorage.setItem(PAGE_SIZE_KEY, '10')
    server.reset(Array.from({ length: 10 }, (_, index) => `Letter ${index}`))
    await open()
    await tick('Letter 0')
    server.documents.push({ ...server.documents[9], id: 'newer', title: 'Newer', create_date: Date.UTC(2027, 0, 1) })
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(toasts()).toHaveLength(1))
    expect(server.tagsOf('doc-0')).toEqual(['y'])
    expect(toasts()[0]).toContain('1 document(s) updated')
  })

  it.each([
    ['addTag', 'y', 'GET /document/doc-1', () => server.documents.filter(({ tags }) => tags.length)],
    ['setLanguage', 'fra', 'POST /document/doc-1', () => server.documents.filter(({ language }) => language === 'fra')],
    ['duplicate', undefined, 'GET /file/list', () => server.documents.filter(({ id }) => id.endsWith('-copy'))],
  ])('%s leaves a document alone that is ticked while it runs, and keeps it ticked', async (action, value, call, done) => {
    await open()
    await tick('Invoice for paper')
    const held = hold(call)
    bar().vm.$emit(action, value)
    await held.reached()
    await tick('Accident report')
    await tick('Invoice for paper')
    held.letGo()
    await vi.waitFor(() => expect(done().map(({ title }) => title)).toEqual(['Invoice for paper']))
    await settled()
    expect(ticked()).toEqual(['Accident report'])
  })

  it('deletes what the question was about, also when the list has changed behind it', async () => {
    await open()
    await tick('Invoice for paper')
    await tick('Accident report')
    bar().vm.$emit('delete')
    await vi.waitFor(() => expect(document.querySelector('.p-confirmdialog')).not.toBeNull())
    await wrapper.get('.search-input').setValue('accident')
    await vi.waitFor(() => expect(titles()).toEqual(['Accident report']))
    await confirm()
    await vi.waitFor(() => expect([...server.deleted].sort()).toEqual(['doc-1', 'doc-2']))
  })

  it('keeps a tag that the menu adds while a bulk tag is under way', async () => {
    await open()
    await tick('Invoice for paper')
    await tick('Accident report')
    await link('Invoice for paper').trigger('contextmenu')
    const held = hold('POST /document/doc-2')
    bar().vm.$emit('addTag', 'y')
    await held.reached()
    wrapper.getComponent(TagQuickMenu).vm.$emit('addTag', 'x')
    await flushPromises()
    held.letGo()
    await vi.waitFor(() => expect(server.tagsOf('doc-1')).toEqual(['x', 'y']))
    await settled()
    expect(server.tagsOf('doc-1')).toEqual(['x', 'y'])
  })

  it('keeps a bulk tag when the quick view still shows the document without it', async () => {
    await open()
    await link('Invoice for paper').trigger('click')
    await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ id: 'doc-1' }))
    quickView().vm.$emit('update:visible', false)
    await tick('Invoice for paper')
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(selectedCount()).toBe('none'))
    const held = hold('GET /document/doc-1')
    await link('Invoice for paper').trigger('click')
    await vi.waitFor(() => expect(quickView().props('visible')).toBe(true))
    quickView().vm.$emit('addTag', 'x')
    await held.reached()
    held.letGo()
    await vi.waitFor(() => expect(server.tagsOf('doc-1')).toEqual(['x', 'y']))
  })

  it('leaves exactly the bulk tag when the tag of before is removed in the quick view', async () => {
    server.documents[1].tags = [TAG('x')]
    await open()
    await link('Invoice for paper').trigger('click')
    await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ tags: [{ id: 'x' }] }))
    quickView().vm.$emit('update:visible', false)
    await tick('Invoice for paper')
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(selectedCount()).toBe('none'))
    await link('Invoice for paper').trigger('click')
    await vi.waitFor(() => expect(quickView().props('visible')).toBe(true))
    const before = server.calls('POST').length
    quickView().vm.$emit('removeTag', 'x')
    await vi.waitFor(() => expect(server.calls('POST')).toHaveLength(before + 1))
    await settled()
    expect(server.tagsOf('doc-1')).toEqual(['y'])
  })

  it('sends nothing but the field that changes', async () => {
    server.documents[1].tags = [TAG('x')]
    await open()
    const sent = () =>
      server.requests.filter(({ call }) => call === 'POST /document/doc-1').map(({ body }) => String(body))
    await tick('Invoice for paper')
    bar().vm.$emit('setLanguage', 'fra')
    await vi.waitFor(() => expect(sent()).toEqual(['partial=true&language=fra']))
    expect(server.calls('GET /document/doc-1'), 'a read counts as opening the document').toEqual([])
    await vi.waitFor(() => expect(selectedCount()).toBe('none'))
    await tick('Invoice for paper')
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(sent().at(-1)).toBe('partial=true&tags=x&tags=y'))
    await settled()
    await link('Invoice for paper').trigger('contextmenu')
    wrapper.getComponent(TagQuickMenu).vm.$emit('removeTag', 'y')
    await vi.waitFor(() => expect(sent().at(-1)).toBe('partial=true&tags=x'))
    await settled()
    wrapper.getComponent(TagQuickMenu).vm.$emit('removeTag', 'x')
    await vi.waitFor(() => expect(sent().at(-1)).toBe('partial=true&clear=tags'))
    expect(server.tagsOf('doc-1')).toEqual([])
  })

  it('says so when a single tag cannot be changed', async () => {
    await open()
    server.refuses = (call) => call === 'POST /document/doc-1'
    await link('Invoice for paper').trigger('contextmenu')
    wrapper.getComponent(TagQuickMenu).vm.$emit('addTag', 'x')
    await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('Failed to update tags')]))
  })

  it('shows a bulk tag in the quick view of a document that was looked at before', async () => {
    await open()
    await link('Invoice for paper').trigger('click')
    await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ id: 'doc-1' }))
    quickView().vm.$emit('update:visible', false)
    await tick('Invoice for paper')
    bar().vm.$emit('addTag', 'y')
    await vi.waitFor(() => expect(selectedCount()).toBe('none'))
    await link('Invoice for paper').trigger('click')
    await vi.waitFor(() => expect(quickView().props('visible')).toBe(true))
    await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ tags: [{ id: 'y' }] }))
  })

  describe('an answer with status 200 that is not from the server', () => {
    const PAGE = '<!DOCTYPE html><title>Please sign in</title>'

    beforeEach(async () => {
      server.documents[1].tags = [TAG('x')]
      await open()
      await tick('Invoice for paper')
      await tick('Accident report')
    })

    it.each([
      ['a page', PAGE],
      ['another document', { id: 'doc-0', tags: [] }],
      ['the document without its tags', { id: 'doc-1' }],
    ])('writes nothing when the read is answered by %s', async (_what, answer) => {
      server.intercepts = (call) => (call === 'GET /document/doc-1' ? answer : undefined)
      bar().vm.$emit('addTag', 'y')
      await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('1 succeeded, 1 failed')]))
      expect(server.calls('POST')).toEqual(['POST /document/doc-2'])
      expect(server.tagsOf('doc-1')).toEqual(['x'])

      await link('Invoice for paper').trigger('contextmenu')
      wrapper.getComponent(TagQuickMenu).vm.$emit('addTag', 'y')
      await vi.waitFor(() => expect(toasts().at(-1)).toContain('Failed to update tags'))
      wrapper.getComponent(TagQuickMenu).vm.$emit('removeTag', 'x')
      await vi.waitFor(() => expect(toasts()).toHaveLength(3))
      expect(server.calls('POST')).toEqual(['POST /document/doc-2'])
    })

    it.each([
      ['addTag', 'y'],
      ['setLanguage', 'fra'],
    ])('counts a document as failed when the write of %s is answered by a page', async (action, value) => {
      server.intercepts = (call) => (call === 'POST /document/doc-1' ? PAGE : undefined)
      bar().vm.$emit(action, value)
      await vi.waitFor(() => expect(toasts()).toEqual([expect.stringContaining('1 succeeded, 1 failed')]))
    })
  })

  describe('a reduction of tags whose dialog is closed while it runs', () => {
    const inDialog = (button: string) => document.querySelector<HTMLButtonElement>(`.tag-reduction-dialog ${button}`)
    const enabled = () => wrapper.findAll('.bulk-actions button:not(:disabled)').length

    async function closeWhileRunning() {
      server.documents[1].tags = [TAG('x'), TAG('y')]
      await open()
      await link('Invoice for paper').trigger('click')
      await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ tags: [{ id: 'x' }, { id: 'y' }] }))
      quickView().vm.$emit('update:visible', false)
      await tick('Invoice for paper')
      bar().vm.$emit('reduceTags')
      await vi.waitFor(() => expect(inDialog('.reduction-confirm-btn')?.disabled).toBe(false))
      const held = hold('POST /tag/reduce')
      inDialog('.reduction-confirm-btn')!.click()
      await held.reached()
      inDialog('.reduction-close-btn')!.click()
      await vi.waitFor(() => expect(inDialog('')).toBeNull())
      return held
    }

    it('locks the other actions until the answer arrives and shows its result', async () => {
      const held = await closeWhileRunning()
      expect(enabled()).toBe(0)
      const before = server.calls('POST').length
      bar().vm.$emit('setLanguage', 'fra')
      bar().vm.$emit('reduceTags')
      await flushPromises()
      expect(server.calls('POST')).toHaveLength(before)

      held.letGo()
      await vi.waitFor(() => expect(enabled()).toBeGreaterThan(0))
      await vi.waitFor(() => expect(entry('Invoice for paper').text()).not.toContain('x'))
      expect(inDialog('')).toBeNull()
      await link('Invoice for paper').trigger('click')
      await vi.waitFor(() => expect(quickView().props('visible')).toBe(true))
      await vi.waitFor(() => expect(quickView().props('document')).toMatchObject({ tags: [{ id: 'y' }] }))

      quickView().vm.$emit('update:visible', false)
      bar().vm.$emit('reduceTags')
      await vi.waitFor(() => expect(inDialog('.reduction-close-btn'), 'it can be opened again').not.toBeNull())
    })

    it('unlocks them when the answer is an error', async () => {
      server.refuses = (call) => call === 'POST /tag/reduce' && server.calls('POST /tag/reduce').length > 1
      const held = await closeWhileRunning()
      expect(enabled()).toBe(0)
      held.letGo()
      await vi.waitFor(() => expect(enabled()).toBeGreaterThan(0))
    })
  })

  it.each(['duplicate', 'download'])('locks every other action while %s reads the files', async (action) => {
    await open()
    await tick('Invoice for paper')
    const held = hold('GET /file/list')
    bar().vm.$emit(action)
    await held.reached()
    const buttons = wrapper.findAll<HTMLButtonElement>('.bulk-actions button')
    expect(buttons.filter(({ element }) => !element.disabled).map((button) => button.text())).toEqual([])
    bar().vm.$emit('setLanguage', 'fra')
    bar().vm.$emit('addTag', 'y')
    bar().vm.$emit('reduceTags')
    bar().vm.$emit('delete')
    bar().vm.$emit(action)
    await flushPromises()
    expect(server.calls('POST')).toEqual([])
    expect(server.calls('GET /file/list')).toHaveLength(1)
    expect(wrapper.findComponent({ name: 'TagReductionDialog' }).exists()).toBe(false)
    expect(document.querySelector('.p-confirmdialog')).toBeNull()
    held.letGo()
    await vi.waitFor(() => expect(wrapper.findAll<HTMLButtonElement>('.bulk-actions button:not(:disabled)').length || selectedCount() === 'none').toBeTruthy())
  })
})

describe('the tag menu', () => {
  it('adds a tag with a click on it in the open menu', async () => {
    await open()
    await link('Invoice for paper').trigger('contextmenu')
    const option = () =>
      [...document.querySelectorAll<HTMLElement>('.tqm-option')].find((row) => row.textContent?.includes('Yoga'))
    await vi.waitFor(() => expect(option()).toBeDefined())
    option()!.click()
    await vi.waitFor(() => expect(entry('Invoice for paper').text()).toContain('Yoga'))
    expect(server.tagsOf('doc-1')).toEqual(['y'])
  })

  it('removes a tag, follows the document and closes when it leaves the list', async () => {
    server.documents[1].tags = [{ id: 'x', name: 'Xylophone', color: '#884422' }]
    await open()
    const menu = () => wrapper.getComponent(TagQuickMenu)
    await link('Invoice for paper').trigger('contextmenu')
    menu().vm.$emit('removeTag', 'x')
    await vi.waitFor(() => expect(menu().props('document')).toMatchObject({ id: 'doc-1', tags: [] }))
    await wrapper.get('.search-input').setValue('accident')
    await vi.waitFor(() => expect(menu().props('document')).toBeNull())
  })
})
