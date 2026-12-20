import { readdirSync, readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, shallowRef, withDirectives, type Component } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import AutoComplete from 'primevue/autocomplete'
import ColorPicker from 'primevue/colorpicker'
import DatePicker from 'primevue/datepicker'
import Menu from 'primevue/menu'
import MultiSelect from 'primevue/multiselect'
import Password from 'primevue/password'
import Popover from 'primevue/popover'
import Select from 'primevue/select'
import Tooltip from 'primevue/tooltip'

vi.mock('../../api/client', () => {
  const never = () => new Promise(() => {})
  return { default: { get: never, post: never, put: never, delete: never } }
})

import { i18n } from '../../i18n'
import TagPicker from '../../components/TagPicker.vue'
import { useAuthStore } from '../../stores/auth'
import { fakeViewport } from '../../testing/viewport'
import NewShell from './NewShell.vue'

// jsdom has no layout, so this shows the ORDER of things and not a picture: everything in the content starts
// right of the navigation that is in the document at the moment of the question, and the observer reports
// when the test says that the browser has finished its layout. That the browser does report then, and where
// the overlay is drawn, is for e2e/tag-picker-overflow.spec.ts.
vi.setConfig({ testTimeout: 20_000 })

const PADDING = 36
const NAVIGATION = { '.shell-rail': 57, 'aside.left-panel': 280 }
const fieldLeft = () =>
  Object.entries(NAVIGATION).reduce((left, [at, width]) => left + (document.querySelector(at) ? width : 0), PADDING)

let width: number
let viewport: ReturnType<typeof fakeViewport>
const observers = new Set<{ report: () => void; targets: Map<Element, ResizeObserverOptions | undefined> }>()

beforeEach(() => {
  observers.clear()
  document.body.replaceChildren()
  localStorage.clear()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      targets = new Map<Element, ResizeObserverOptions | undefined>()
      constructor(readonly report: () => void) {
        observers.add(this)
      }
      observe(target: Element, options?: ResizeObserverOptions) {
        this.targets.set(target, options)
      }
      unobserve(target: Element) {
        this.targets.delete(target)
      }
      disconnect() {
        this.targets.clear()
      }
    },
  )
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const left = this.closest('main') ? fieldLeft() : 0
    return { left, right: left + 100, top: 50, bottom: 90, width: 100, height: 40, x: left, y: 50 } as DOMRect
  })
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    const shown = this.isConnected && !this.closest('[hidden]')
    return (shown ? [this.getBoundingClientRect()] : []) as unknown as DOMRectList
  })
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockImplementation(() => width)
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = { anonymous: false, username: 'admin', base_functions: [] } as unknown as typeof auth.user
  auth.initialized = true
  return () => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  }
})

async function openShell(at: number, screen: Component) {
  width = at
  viewport = fakeViewport(at)
  const router = createRouter({
    history: createWebHashHistory(),
    routes: ['documents', 'tags', 'document-trash', 'history', 'settings-hub', 'document-add', 'settings-account', 'settings-api-keys']
      .map((name, i) => ({ path: i ? `/${name}` : '/', name, component: screen })),
  })
  await router.push('/')
  const wrapper = mount(NewShell, {
    attachTo: document.body,
    global: {
      stubs: { transition: false },
      plugins: [
        router,
        i18n,
        PrimeVue,
        ToastService,
        ConfirmationService,
        [VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }],
      ],
    },
  })
  await flushPromises()
  return wrapper
}

/** One frame of a browser: the window's event, the media queries, and at the end what the new layout brought. */
async function turnTo(next: number) {
  width = next
  viewport.resize(next)
  await flushPromises()
  viewport.answerQueries()
  await flushPromises()
  await layoutDone()
}
/** The frame has another size. A popover observes itself as well, and its own size stays as it was. */
async function layoutDone() {
  for (const { report, targets } of observers) if ([...targets.keys()].some((el) => el.closest('.app-shell'))) report()
  await flushPromises()
}

const left = (panel: Element | null) => (panel as HTMLElement | null)?.style.insetInlineStart
const CHANGES = [
  ['rail to bar', 727, 393],
  ['bar to rail', 393, 727],
  ['panel to rail', 1180, 820],
  ['rail to panel', 820, 1180],
  ['panel to bar', 1180, 393],
  ['bar to panel', 393, 1180],
] as const

const options = ['one', 'two']
const entries = [{ label: 'One' }]
const shown = (name: string) => async (wrapper: VueWrapper) => {
  const vm = wrapper.findComponent({ name }).vm as unknown as { show: () => void }
  vm.show()
}
const set = (name: string) => async (wrapper: VueWrapper) => {
  const vm = wrapper.findComponent({ name }).vm as unknown as { overlayVisible: boolean }
  vm.overlayVisible = true
}
const atButton = (name: string) => async (wrapper: VueWrapper) => {
  const vm = wrapper.findComponent({ name }).vm as unknown as { show: (event: Event) => void }
  const button = wrapper.find('main .anchor').element
  vm.show({ currentTarget: button, target: button } as unknown as Event)
}

/** Every overlay of PrimeVue that the app anchors to something, and how it is opened here. */
const KINDS: Record<string, { screen: () => unknown; open: (wrapper: VueWrapper) => Promise<void>; panel: string }> = {
  autocomplete: { screen: () => h(AutoComplete, { suggestions: options }), open: shown('AutoComplete'), panel: '.p-autocomplete-overlay' },
  colorpicker: { screen: () => h(ColorPicker), open: set('ColorPicker'), panel: '.p-colorpicker-panel' },
  datepicker: { screen: () => h(DatePicker), open: set('DatePicker'), panel: '.p-datepicker-panel' },
  menu: {
    screen: () => [h('button', { class: 'anchor' }), h(Menu, { popup: true, model: entries, class: 'at-anchor' })],
    open: async (wrapper) => {
      const menu = wrapper.findAllComponents(Menu).find((one) => one.props('model') === entries)!
      const button = wrapper.find('main .anchor').element
      ;(menu.vm as unknown as { show: (event: unknown) => void }).show({ currentTarget: button })
    },
    panel: '.at-anchor',
  },
  multiselect: { screen: () => h(MultiSelect, { options }), open: shown('MultiSelect'), panel: '.p-multiselect-overlay' },
  password: { screen: () => h(Password), open: set('Password'), panel: '.p-password-overlay' },
  popover: {
    screen: () => [h('button', { class: 'anchor' }), h(Popover, null, () => 'text')],
    open: atButton('Popover'),
    panel: '.p-popover',
  },
  select: { screen: () => h(Select, { options }), open: shown('Select'), panel: '.p-select-overlay' },
}

async function openKind(kind: string, at: number, render = KINDS[kind].screen) {
  const wrapper = await openShell(at, defineComponent({ render: () => h('div', render() as never) }))
  await KINDS[kind].open(wrapper)
  await flushPromises()
  const panel = document.querySelector(KINDS[kind].panel)
  expect(left(panel), 'open and on its field').toBe(`${fieldLeft()}px`)
  return { wrapper, panel }
}

describe('what is open on a touch screen stays on its field', () => {
  for (const kind of Object.keys(KINDS)) {
    it.each(CHANGES)(`${kind}: %s`, async (_name, from, to) => {
      const { panel } = await openKind(kind, from)
      const before = left(panel)
      await turnTo(to)
      expect(panel!.isConnected, 'still open').toBe(true)
      expect(left(panel)).toBe(`${fieldLeft()}px`)
      expect(left(panel), 'the field has moved').not.toBe(before)
    })
  }

  it.each(CHANGES)('the tag picker, with the room it has there: %s', async (_name, from, to) => {
    const wrapper = await openShell(
      from,
      defineComponent({ render: () => h(TagPicker, { modelValue: [], tags: [], placeholder: '', clearFilterLabel: 'clear' }) }),
    )
    ;(wrapper.findComponent(TagPicker).vm as unknown as { show: () => void }).show()
    await flushPromises()
    const panel = document.querySelector<HTMLElement>('.p-multiselect-overlay')!
    const search = panel.querySelector<HTMLInputElement>('input.tp-filter-input')!
    search.value = 'half a na'
    search.dispatchEvent(new Event('input'))
    await flushPromises()
    expect(document.activeElement).toBe(search)
    await turnTo(to)
    expect(panel.isConnected, 'still open').toBe(true)
    expect(left(panel)).toBe(`${fieldLeft()}px`)
    expect(panel.querySelector('input.tp-filter-input')).toBe(search)
    expect([document.activeElement, search.value], 'typing can go on').toEqual([search, 'half a na'])
    expect(panel.style.maxWidth).toBe(`${to - fieldLeft()}px`)
  })

  it('covers everything of PrimeVue that the app uses and that stands at something else', () => {
    const used = new Set<string>()
    for (const file of readdirSync('src', { recursive: true, encoding: 'utf8' })) {
      if (!/\.(vue|ts)$/.test(file) || file.endsWith('.spec.ts')) continue
      const source = readFileSync(`src/${file}`, 'utf8')
      for (const [, name] of source.matchAll(/from 'primevue\/([a-z]+)'/g)) used.add(name)
      // The walk starts only when a panel stands in the body, which is where they all go without this.
      expect(source, file).not.toMatch(/append-?to\b/i)
    }
    const sources = (name: string, kind: string) =>
      readdirSync(`node_modules/primevue/${name}`)
        .filter((file) => file.endsWith(kind))
        .map((file) => readFileSync(`node_modules/primevue/${name}/${file}`, 'utf8'))
    const components = [...used].filter((name) => sources(name, '.vue').some((source) => source.includes('alignOverlay() {')))
    // The filters in the columns of a table are anchored as well, and no table here has one.
    expect(components.filter((name) => name !== 'datatable').sort()).toEqual(Object.keys(KINDS).sort())
    const directives = [...used].filter((name) =>
      sources(name, '.mjs').some((source) => source.includes('basedirective') && source.includes('document.body.append')),
    )
    expect(directives).toEqual(['tooltip'])
  })
})

it('a calendar takes its width anew', async () => {
  // The two rules of CSS that matter here and nothing more: an inline width counts before the one of the
  // content, and the smallest width before both.
  const CONTENT = 280
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
    if (!this.matches('.p-datepicker-panel')) return width - fieldLeft() - PADDING
    return Math.max(parseFloat(this.style.width) || CONTENT, parseFloat(this.style.minWidth) || 0)
  })
  const { panel } = await openKind('datepicker', 727)
  await turnTo(393)
  const style = (panel as HTMLElement).style
  expect([style.width, style.minWidth]).toEqual([`${CONTENT}px`, `${393 - 2 * PADDING}px`])
})

describe('a tooltip', () => {
  const screen = defineComponent({
    render: () =>
      ['with', 'without'].map((name) =>
        withDirectives(h('button', { class: name }), [[Tooltip, `${name} pointer`]]),
      ),
  })
  const tooltips = () => Array.from(document.querySelectorAll('.p-tooltip'), (el) => el.textContent)
  const point = async (type: string) => {
    document.querySelector('button.with')!.dispatchEvent(new MouseEvent(type))
    await vi.waitFor(() => expect(tooltips()).toEqual(type === 'mouseenter' ? ['with pointer'] : []))
  }

  it('does not stay where its button was', async () => {
    await openShell(727, screen)
    await point('mouseenter')
    width = 393
    viewport.resize(393)
    expect(tooltips(), 'PrimeVue leaves it open on a touch screen').toEqual(['with pointer'])
    viewport.answerQueries()
    await flushPromises()
    await layoutDone()
    expect(tooltips()).toEqual([])
    // Past the pause that PrimeVue makes before the button listens again.
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(tooltips(), 'and does not come back by itself').toEqual([])
    await point('mouseenter')
  })

  it('is not opened by a change of the layout', async () => {
    await openShell(727, screen)
    await point('mouseenter')
    await point('mouseleave')
    await turnTo(393)
    expect(tooltips()).toEqual([])
  })
})

it('asks nobody while nothing is open, and then places the list of the tag picker once', async () => {
  const wrapper = await openShell(
    727,
    defineComponent({ render: () => h(TagPicker, { modelValue: [], tags: [], placeholder: '', clearFilterLabel: 'clear' }) }),
  )
  const picker = wrapper.findComponent(TagPicker).vm as unknown as { $: { exposed: { alignOverlay: () => void } }; show: () => void }
  const list = wrapper.findComponent(MultiSelect).vm as unknown as { $: { ctx: { alignOverlay: () => void } } }
  const asked = vi.spyOn(picker.$.exposed, 'alignOverlay')
  await layoutDone()
  expect(asked).not.toHaveBeenCalled()

  picker.show()
  await flushPromises()
  const placed = vi.spyOn(list.$.ctx, 'alignOverlay')
  await layoutDone()
  expect([asked.mock.calls.length, placed.mock.calls.length]).toEqual([1, 1])
})

it('the list of the tag picker has its new room and no place when it is measured for the last time', async () => {
  const wrapper = await openShell(
    727,
    defineComponent({ render: () => h(TagPicker, { modelValue: [], tags: [], placeholder: '', clearFilterLabel: 'clear' }) }),
  )
  ;(wrapper.findComponent(TagPicker).vm as unknown as { show: () => void }).show()
  await flushPromises()
  const { style } = document.querySelector<HTMLElement>('.p-multiselect-overlay')!
  const { ctx } = (wrapper.findComponent(MultiSelect).vm as unknown as { $: { ctx: { alignOverlay: () => void } } }).$
  const real = ctx.alignOverlay
  const measured: string[][] = []
  ctx.alignOverlay = () => {
    measured.push([style.maxWidth, style.insetInlineStart])
    real()
  }
  await turnTo(393)
  expect(measured).toEqual([
    // Its own answer to the window, which is all there is in the old shell.
    ['300px', '93px'],
    ['357px', ''],
  ])
})

it('also after the screen has been drawn again', async () => {
  const round = ref(0)
  const { panel } = await openKind('select', 727, () => [h('p', round.value), h(Select, { options })])
  round.value++
  await nextTick()
  await turnTo(393)
  expect(left(panel)).toBe(`${PADDING}px`)
})

it('a list in a popover comes to its field after the popover has moved', async () => {
  const order: string[] = []
  const { wrapper } = await openKind('popover', 727, () => [
    h('button', { class: 'anchor' }),
    h(Popover, null, () => h(Select, { options })),
  ])
  await KINDS.select.open(wrapper)
  await flushPromises()
  for (const name of ['Popover', 'Select']) {
    const vm = wrapper.findComponent({ name }).vm as unknown as { $: { ctx: Record<string, () => void> } }
    const real = vm.$.ctx.alignOverlay
    vm.$.ctx.alignOverlay = () => {
      order.push(name)
      real()
    }
  }
  await layoutDone()
  expect(order).toEqual(['Popover', 'Select'])
})

it('leaves alone what is closed, and what has lost its field', async () => {
  const gone = shallowRef(false)
  const { wrapper, panel } = await openKind('popover', 727, () => [
    h('button', { class: 'anchor', hidden: gone.value }),
    h(Popover, null, () => 'text'),
    h(Select, { options }),
  ])
  const select = wrapper.findComponent(Select)
  gone.value = true
  const before = left(panel)
  await turnTo(393)
  expect(left(panel), 'not in the corner of the page').toBe(before)
  expect((select.vm as unknown as { overlay: unknown }).overlay ?? null).toBe(null)
})

it('observes nothing once the shell is gone', async () => {
  const { wrapper } = await openKind('select', 727)
  const frame = [...observers].filter(({ targets }) => [...targets.keys()].some((el) => el.id === 'main-content'))
  expect(frame).toHaveLength(1)
  // With the content box a scrollbar would count as a change of the layout.
  const borderBox = { box: 'border-box' }
  expect([...frame[0].targets.values()], 'the shell and its content').toEqual([borderBox, borderBox])
  wrapper.unmount()
  expect(frame[0].targets.size).toBe(0)
})
