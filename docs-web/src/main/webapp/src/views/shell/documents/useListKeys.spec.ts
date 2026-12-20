import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { DocumentListItem } from '../../../api/document'
import { useListKeys } from './useListKeys'

// Real links in a real container; only their places on the screen are given, because jsdom has no layout.

const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
const visible = ref<DocumentListItem[]>([])
const selectedIds = ref<ReadonlySet<string>>(new Set())
let container: HTMLElement

function setup({ columns = 0 } = {}) {
  container = document.createElement('div')
  container.innerHTML = ids
    .map((id) => `<div><button>star</button><a class="${columns ? 'card-open' : 'doc-title'}" href="#${id}">${id}</a></div>`)
    .join('')
  document.body.replaceChildren(container)
  links().forEach((link, index) => {
    const top = Math.floor(index / (columns || 1)) * 100
    vi.spyOn(link, 'getBoundingClientRect').mockReturnValue({ top } as DOMRect)
  })
  const list = {
    visible,
    selectedIds,
    setSelected: (next: Iterable<string>) => (selectedIds.value = new Set(next)),
    toggle: (id: string) => {
      const next = new Set(selectedIds.value)
      if (!next.delete(id)) next.add(id)
      selectedIds.value = next
    },
    selectAllVisible: () => (selectedIds.value = new Set(visible.value.map(({ id }) => id))),
    clearSelection: () => (selectedIds.value = new Set()),
  }
  container.addEventListener('keydown', useListKeys(list, () => columns > 0))
}
const links = () => [...container.querySelectorAll('a')]
const focused = () => document.activeElement?.textContent
const focus = (id: string) => links()[ids.indexOf(id)].focus()
const selection = () => [...selectedIds.value].sort().join('')

/** Presses a key on what has the focus; returns whether the browser was kept from acting on it too. */
function press(key: string, more: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
  document.activeElement!.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  visible.value = ids.map((id) => ({ id }) as DocumentListItem)
  selectedIds.value = new Set()
})

describe('in rows', () => {
  beforeEach(() => setup())

  it('moves with Up, Down, Home and End and stops at both ends', () => {
    focus('a')
    expect(press('ArrowDown')).toBe(true)
    expect(focused()).toBe('b')
    press('End')
    expect(focused()).toBe('h')
    expect(press('ArrowDown')).toBe(true)
    expect(focused()).toBe('h')
    press('Home')
    press('ArrowUp')
    expect(focused()).toBe('a')
    expect(selection()).toBe('')
  })

  it('leaves Left and Right to the browser', () => {
    focus('b')
    expect(press('ArrowRight')).toBe(false)
    expect(press('ArrowLeft')).toBe(false)
    expect(focused()).toBe('b')
  })

  it('selects and deselects with Space, once for each press', () => {
    focus('b')
    expect(press(' ')).toBe(true)
    expect(press(' ', { repeat: true })).toBe(true)
    expect(selection()).toBe('b')
    press(' ')
    expect(selection()).toBe('')
  })

  it('grows and shrinks a run with Shift and keeps what was selected before', () => {
    focus('a')
    press(' ')
    focus('c')
    press('ArrowDown', { shiftKey: true })
    press('ArrowDown', { shiftKey: true })
    expect(focused()).toBe('e')
    expect(selection()).toBe('acde')
    press('ArrowUp', { shiftKey: true })
    expect(selection()).toBe('acd')
    press('ArrowUp', { shiftKey: true })
    press('ArrowUp', { shiftKey: true })
    expect(selection()).toBe('abc')
  })

  it('begins a new run after a move without Shift', () => {
    focus('a')
    press('ArrowDown', { shiftKey: true })
    press('ArrowDown')
    press('ArrowDown')
    press('ArrowDown', { shiftKey: true })
    expect(selection()).toBe('abde')
  })

  it('keeps a run while Shift is pressed again', () => {
    focus('a')
    press('ArrowDown', { shiftKey: true })
    press('Shift', { shiftKey: true })
    press('ArrowUp', { shiftKey: true })
    expect(selection()).toBe('a')
  })

  describe('forgets a run', () => {
    beforeEach(() => {
      focus('d')
      press(' ')
      focus('a')
      press('ArrowDown', { shiftKey: true })
      expect(selection()).toBe('abd')
    })

    it('when the selection is cleared or changed with the mouse', () => {
      selectedIds.value = new Set()
      press('ArrowDown', { shiftKey: true })
      expect(selection()).toBe('bc')
      selectedIds.value = new Set(['c', 'h'])
      press('ArrowDown', { shiftKey: true })
      expect(selection()).toBe('cdh')
    })

    it('when the documents around the focus change their order', () => {
      const [a, b, c, ...rest] = visible.value
      visible.value = [c, b, a, ...rest]
      const [first, , third] = links().map((each) => each.parentElement!)
      container.prepend(third)
      container.insertBefore(first, links()[3].parentElement)
      expect(links().map((each) => each.textContent).join('')).toBe('cbadefgh')
      links()[1].focus()
      press('ArrowUp', { shiftKey: true })
      expect(focused()).toBe('c')
      expect(selection()).toBe('abcd')
    })

    it('but not when the list was only read again', () => {
      visible.value = [...visible.value]
      selectedIds.value = new Set([...selectedIds.value].reverse())
      press('ArrowUp', { shiftKey: true })
      expect(selection()).toBe('ad')
    })
  })

  it.each([{ ctrlKey: true }, { metaKey: true }])('selects all with %o and A', (modifier) => {
    focus('a')
    expect(press('a', modifier)).toBe(true)
    expect(selection()).toBe('abcdefgh')
  })

  it('clears the selection with Escape, and leaves Escape alone when there is none', () => {
    focus('a')
    press(' ')
    expect(press('Escape')).toBe(true)
    expect(selection()).toBe('')
    expect(press('Escape')).toBe(false)
  })

  it.each([
    ['Enter', {}],
    ['Tab', {}],
    ['a', {}],
    ['c', { ctrlKey: true }],
    ['ArrowDown', { altKey: true }],
    ['ArrowDown', { ctrlKey: true }],
  ])('leaves %s %o to the browser', (key, more) => {
    focus('b')
    expect(press(key, more)).toBe(false)
    expect(focused()).toBe('b')
    expect(selection()).toBe('')
  })

  it('answers only while a title has the focus', () => {
    container.querySelector('button')!.focus()
    expect(press(' ')).toBe(false)
    expect(press('ArrowDown')).toBe(false)
    expect(selection()).toBe('')
  })

  it('does nothing with one document but select it', () => {
    visible.value = visible.value.slice(0, 1)
    links().slice(1).forEach((link) => link.remove())
    focus('a')
    press('ArrowDown', { shiftKey: true })
    expect(focused()).toBe('a')
    expect(selection()).toBe('a')
  })
})

describe('in a grid of three columns', () => {
  beforeEach(() => setup({ columns: 3 }))

  it('moves by one with Left and Right and by a row with Up and Down', () => {
    focus('b')
    press('ArrowDown')
    expect(focused()).toBe('e')
    press('ArrowRight')
    expect(focused()).toBe('f')
    press('ArrowUp')
    expect(focused()).toBe('c')
    press('ArrowLeft')
    expect(focused()).toBe('b')
    press('ArrowUp')
    expect(focused()).toBe('b')
  })

  it('goes to the last document when the row below is too short', () => {
    focus('f')
    press('ArrowDown')
    expect(focused()).toBe('h')
    focus('g')
    press('ArrowDown')
    expect(focused()).toBe('g')
  })

  it('selects everything it passes with Shift', () => {
    focus('b')
    press('ArrowDown', { shiftKey: true })
    expect(selection()).toBe('bcde')
  })
})
