import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { useTreeFilterExpansion, tagSearchText } from './useTreeFilterExpansion'

interface Node {
  key: string
  label: string
  data: { name: string }
  children: Node[]
}

function node(key: string, name: string, children: Node[] = []): Node {
  return { key, label: name, data: { name }, children }
}

// Two branches, one of them two levels deep: parents are p1, p2 and p2a.
const nodes: Node[] = [
  node('p1', 'Finance', [node('c1', 'Invoices')]),
  node('p2', 'Home', [node('p2a', 'Car', [node('c2', 'Insurance')])]),
  node('leaf', 'Loose'),
]

function inputEvent(value: string): Event {
  const input = document.createElement('input')
  input.value = value
  const event = new Event('input', { bubbles: true })
  Object.defineProperty(event, 'target', { value: input })
  return event
}

describe('useTreeFilterExpansion', () => {
  it('a query expands every parent node of the tree, however deep', () => {
    const expanded = ref<Record<string, boolean>>({ p1: true })
    const f = useTreeFilterExpansion(expanded, () => nodes)
    f.onTreeFilterInput(inputEvent('ins'))
    expect(expanded.value).toEqual({ p1: true, p2: true, p2a: true })
    expect(f.isFiltering.value).toBe(true)
  })

  it('clearing the query restores exactly the expansion from before the search', () => {
    const expanded = ref<Record<string, boolean>>({ p2: true })
    const f = useTreeFilterExpansion(expanded, () => nodes)
    f.onTreeFilterInput(inputEvent('i'))
    f.onTreeFilterInput(inputEvent('in'))
    f.onTreeFilterInput(inputEvent(''))
    expect(expanded.value).toEqual({ p2: true })
    expect(f.isFiltering.value).toBe(false)
  })

  it('a whitespace-only query is no query: nothing is expanded or saved', () => {
    const expanded = ref<Record<string, boolean>>({})
    const f = useTreeFilterExpansion(expanded, () => nodes)
    f.onTreeFilterInput(inputEvent('   '))
    expect(expanded.value).toEqual({})
    expect(f.isFiltering.value).toBe(false)
  })

  it('an input event from something that is not a text box leaves expansion alone', () => {
    const expanded = ref<Record<string, boolean>>({ p1: true })
    const f = useTreeFilterExpansion(expanded, () => nodes)
    const event = new Event('input', { bubbles: true })
    Object.defineProperty(event, 'target', { value: document.createElement('div') })
    f.onTreeFilterInput(event)
    expect(expanded.value).toEqual({ p1: true })
    expect(f.isFiltering.value).toBe(false)
  })

  it('a base expansion arriving DURING a search lands in the snapshot, not the live view', () => {
    const expanded = ref<Record<string, boolean>>({})
    const f = useTreeFilterExpansion(expanded, () => nodes)
    f.onTreeFilterInput(inputEvent('ins'))
    // e.g. the user picked a tag mid-search and the store now expands its ancestors
    f.setBaseExpandedKeys({ p2: true, p2a: true })
    expect(expanded.value).toEqual({ p1: true, p2: true, p2a: true })
    f.onTreeFilterInput(inputEvent(''))
    expect(expanded.value).toEqual({ p2: true, p2a: true })
  })

  it('a base expansion with no search active applies to the live view at once', () => {
    const expanded = ref<Record<string, boolean>>({})
    const f = useTreeFilterExpansion(expanded, () => nodes)
    f.setBaseExpandedKeys({ p1: true })
    expect(expanded.value).toEqual({ p1: true })
  })

  it('endSearch drops the saved expansion and adopts the given keys', () => {
    const expanded = ref<Record<string, boolean>>({ p1: true })
    const f = useTreeFilterExpansion(expanded, () => nodes)
    f.onTreeFilterInput(inputEvent('ins'))
    f.endSearch({ other: true })
    expect(expanded.value).toEqual({ other: true })
    expect(f.isFiltering.value).toBe(false)
    // a later clear-to-empty must not resurrect the discarded snapshot
    f.onTreeFilterInput(inputEvent(''))
    expect(expanded.value).toEqual({ other: true })
  })

  it('filterBy searches the node TAG through the shared search text, not the display label', () => {
    // The search text is a property of the tag (the hook a later synonym search extends),
    // so a node whose label differs from its tag still matches on the tag.
    const f = useTreeFilterExpansion(ref({}), () => nodes)
    const tag = { name: 'Tax 2024' }
    expect(f.filterBy({ key: 'x', label: 'shown differently', data: tag, children: [] })).toBe(tagSearchText(tag))
    expect(tagSearchText(tag)).toBe('Tax 2024')
    // A node without a tag (none exist in the tag trees today) falls back to its label.
    expect(f.filterBy({ key: 'y', label: 'Plain' })).toBe('Plain')
  })

  // #322: a tag is found by its synonyms too.
  it('the shared search text carries the synonyms, one per line', () => {
    const defekt = { name: 'defekt', synonyms: ['kaputt', 'hin'] }
    expect(tagSearchText(defekt)).toBe('defekt\nkaputt\nhin')
    expect(tagSearchText({ name: 'plain', synonyms: [] })).toBe('plain')
    const f = useTreeFilterExpansion(ref({}), () => nodes)
    expect(f.filterBy({ key: 'd', label: 'defekt', data: defekt })).toContain('kaputt')
  })

  it('a query cannot match across two names of one tag', () => {
    // Names cannot hold whitespace and the filter box cannot hold a newline, so a newline join
    // keeps every match inside ONE name. A space join would let "t k" match "defekt kaputt".
    const text = tagSearchText({ name: 'defekt', synonyms: ['kaputt'] }).toLocaleLowerCase()
    expect(text.includes('t k')).toBe(false)
    expect(text.includes('kaputt')).toBe(true)
  })

  it('keeps the live query, so a node can say which synonym it was found by', () => {
    const f = useTreeFilterExpansion(ref({}), () => nodes)
    expect(f.query.value).toBe('')
    f.onTreeFilterInput(inputEvent('kap'))
    expect(f.query.value).toBe('kap')
    f.onTreeFilterInput(inputEvent(''))
    expect(f.query.value).toBe('')
    f.onTreeFilterInput(inputEvent('kap'))
    f.endSearch({})
    expect(f.query.value).toBe('')
  })
})
