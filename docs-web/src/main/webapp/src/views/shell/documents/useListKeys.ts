import type { Ref } from 'vue'
import type { DocumentListItem } from '../../../api/document'

interface SelectableList {
  visible: Ref<DocumentListItem[]>
  selectedIds: Ref<ReadonlySet<string>>
  setSelected: (ids: Iterable<string>) => void
  toggle: (id: string) => void
  selectAllVisible: () => void
  clearSelection: () => void
}

const TITLE_LINKS = 'a.doc-title, a.card-open'

/**
 * The keys of the document list, for every layout. They work while a title has the focus. Every title stays a
 * Tab stop of its own, so nobody has to know them.
 *
 * The element that gets the handler holds one title link per shown document, in the shown order.
 */
export function useListKeys(list: SelectableList, isGrid: () => boolean) {
  // The run of Shift and arrows in progress: where it began and what was selected then, and what it has led to.
  // It goes on only from exactly there; a click, another order or a new result ends it.
  let run: { from: number; before: ReadonlySet<string>; at: number; selected: ReadonlySet<string>; shown: string } | null =
    null

  return function onKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey) return
    const links = Array.from((event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(TITLE_LINKS))
    const current = links.indexOf(event.target as HTMLElement)
    const document = list.visible.value[current]
    if (!document) return

    const previousRun = run
    if (event.key !== 'Shift') run = null

    if (event.ctrlKey || event.metaKey) {
      if (event.shiftKey || event.key.toLowerCase() !== 'a') return
      event.preventDefault()
      list.selectAllVisible()
      return
    }

    if (event.key === ' ' && !event.shiftKey) {
      event.preventDefault()
      if (!event.repeat) list.toggle(document.id)
      return
    }
    if (event.key === 'Escape') {
      if (!list.selectedIds.value.size) return
      event.preventDefault()
      list.clearSelection()
      return
    }

    const next = target(event.key, current, links, isGrid())
    if (next === null) return
    event.preventDefault()
    if (event.shiftKey) {
      const selected = list.selectedIds.value
      const shown = list.visible.value.map(({ id }) => id)
      const goesOn =
        previousRun?.at === current && previousRun.shown === shown.join() && isSame(previousRun.selected, selected)
      const { from, before } = goesOn ? previousRun : { from: current, before: selected }
      list.setSelected([...before, ...shown.slice(Math.min(from, next), Math.max(from, next) + 1)])
      run = { from, before, at: next, selected: list.selectedIds.value, shown: shown.join() }
    }
    links[next].focus()
  }
}

function isSame(a: ReadonlySet<string>, b: ReadonlySet<string>) {
  return a.size === b.size && [...a].every((id) => b.has(id))
}

/** The index a key leads to; null when it is not one of the keys that move. */
function target(key: string, current: number, links: HTMLElement[], grid: boolean): number | null {
  const last = links.length - 1
  if (key === 'Home') return 0
  if (key === 'End') return last
  if (grid && key === 'ArrowLeft') return Math.max(0, current - 1)
  if (grid && key === 'ArrowRight') return Math.min(last, current + 1)
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return null

  const columns = grid ? columnsOf(links) : 1
  if (key === 'ArrowUp') return current - columns >= 0 ? current - columns : current
  if (current + columns <= last) return current + columns
  // The last row may be shorter than the one above it.
  const isLastRow = Math.floor(current / columns) === Math.floor(last / columns)
  return isLastRow ? current : last
}

function columnsOf(links: HTMLElement[]): number {
  const top = links[0].getBoundingClientRect().top
  const second = links.findIndex((link) => link.getBoundingClientRect().top > top)
  return second === -1 ? links.length : second
}
