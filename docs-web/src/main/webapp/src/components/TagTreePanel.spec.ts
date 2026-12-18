import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import PrimeVue from 'primevue/config'
import TagTreePanel from './TagTreePanel.vue'
import { useCoOccurrenceTree, MAX_FACET_CHILDREN } from '../composables/useCoOccurrenceTree'
import type { Tag, CoOccurrencePair } from '../api/tag'

// vue-i18n stub: return the key (with count baked in for overflow) so assertions
// target logic, not copy.
import { vi } from 'vitest'
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (k: string, params?: Record<string, unknown>) =>
      params && 'count' in params ? `${k}:${params.count}` : k,
  }),
}))

// Build a dense fixture: `roots` tags, all pairwise co-occurring, distinct
// counts. Identical in shape to the composable spec's dense fixture.
function denseFixture(roots: number) {
  const tags: Tag[] = Array.from({ length: roots }, (_, i) => ({
    id: `t${i}`,
    name: `tag-${String(i).padStart(4, '0')}`,
    color: '#123456',
    parent: null,
  }))
  const stats: Record<string, number> = {}
  for (let i = 0; i < roots; i++) stats[`t${i}`] = roots - i
  const pairs: CoOccurrencePair[] = []
  for (let i = 0; i < roots; i++) {
    for (let j = i + 1; j < roots; j++) {
      pairs.push({ tagA: `t${i}`, tagB: `t${j}`, count: i * roots + j })
    }
  }
  return { tags, stats, pairs }
}

const modeOptions = [
  { label: 'AND', value: 'and' as const },
  { label: 'OR', value: 'or' as const },
]

function mountPanel(
  tagTreeNodes: unknown[],
  extra: Partial<Record<string, unknown>> = {},
) {
  return mount(TagTreePanel, {
    props: {
      tagMode: 'and',
      modeOptions,
      tagTreeNodes,
      expandedKeys: {},
      selectedTagIds: new Set<string>(),
      excludedTagIds: new Set<string>(),
      tagCounts: {},
      ...extra,
    } as never,
    attachTo: document.body,
    global: { plugins: [[PrimeVue, { theme: 'none' }]] },
  })
}

describe('TagTreePanel — bounded dense render (#12)', () => {
  // The #12 freeze cause was the CHILD combinatorial explosion (352 roots ×
  // ~351 children each ≈ 123k child nodes), not the flat root count. The cap
  // bounds the child surface; the mounted render test proves that when a
  // densely-connected root is EXPANDED, its rendered child DOM is capped at
  // MAX_FACET_CHILDREN regardless of how many tags it co-occurs with.
  //
  // Root-COUNT rendering (PrimeVue Tree renders every root row eagerly) is
  // intentionally exercised with a moderate root count here: in jsdom the
  // per-row cost is ~40ms and scales super-linearly, so mounting all 352 roots
  // is a TEST-ENVIRONMENT artifact (~15s), not a production freeze. That
  // residual root-eager-render cost is the recorded v3.4 virtualization
  // escalation (see fence report); this phase's fix is the child bound, proven
  // both structurally (useCoOccurrenceTree.spec.ts on the full 352-tag fixture)
  // and here on the mounted render.
  it('caps the rendered child DOM of a densely-connected root at MAX_FACET_CHILDREN', async () => {
    // One root co-occurring with 300 neighbours — the exact child-explosion the
    // cap fixes — plus a small set of sibling roots to keep the mount cheap.
    const NEIGHBOURS = 300
    const tags: Tag[] = [{ id: 'r', name: 'root', color: '#111', parent: null }]
    const stats: Record<string, number> = { r: 500 }
    const pairs: CoOccurrencePair[] = []
    for (let i = 0; i < NEIGHBOURS; i++) {
      const id = `n${i}`
      tags.push({ id, name: `n-${String(i).padStart(4, '0')}`, color: '#000', parent: null })
      stats[id] = 1
      pairs.push({ tagA: 'r', tagB: id, count: i + 1 })
    }
    const { treeNodes } = useCoOccurrenceTree(ref(tags), ref(stats), ref(pairs))
    const nodes = treeNodes.value
    // Expand the dense root so its children actually render (a collapsed tree
    // renders nothing and proves nothing).
    const wrapper = mountPanel(nodes, { expandedKeys: { r: true } })
    await flushPromises()

    const rootRow = nodes.find((n) => n.key === 'r')!
    // Structural: the root's own child array is bounded.
    expect((rootRow.children ?? []).length).toBe(MAX_FACET_CHILDREN)

    // Rendered DOM under the expanded root: exactly MAX_FACET_CHILDREN rows for
    // it — (MAX_FACET_CHILDREN - 1) interactive tag rows + 1 non-interactive
    // overflow row. The root itself is one more interactive row; there are
    // NEIGHBOURS other roots too (each with docCount 1), but NONE of them are
    // expanded, so only the dense root's children render.
    const overflowEls = wrapper.findAll('.tag-tree-node.tag-overflow')
    expect(overflowEls.length).toBe(1)

    // The dense root's rendered children = 19 interactive + 1 overflow = 20.
    // Total interactive tag rows = (1 + NEIGHBOURS) roots + 19 expanded children.
    const interactive = wrapper.findAll('.tag-tree-node[role="button"]')
    expect(interactive.length).toBe(1 + NEIGHBOURS + (MAX_FACET_CHILDREN - 1))
  }, 60000)

  it('builds the full 352-tag dense fixture within a generous wall-clock bound', () => {
    // The actual fix: the tree BUILD (cap + memoize) does not blow up on the
    // #12 reporter's ~350-tag scenario. Rendering is asserted structurally
    // above; the build is the algorithmic bound.
    const { tags, stats, pairs } = denseFixture(352)
    const start = performance.now()
    const { treeNodes } = useCoOccurrenceTree(ref(tags), ref(stats), ref(pairs))
    // Force evaluation of the whole tree + every child array.
    let total = 0
    for (const n of treeNodes.value) total += 1 + (n.children?.length ?? 0)
    const elapsed = performance.now() - start
    expect(total).toBe(352 * (1 + MAX_FACET_CHILDREN))
    expect(elapsed).toBeLessThan(2000)
  })
})

describe('TagTreePanel — parent count roll-up (#66)', () => {
  // A tree-mode leaf's count is sourced from the flat `tagCounts` map (server
  // /tag/stats `stats` — per-tag, NO hierarchical roll-up). An unused tag has no
  // entry. The bug: a PARENT whose descendants carry documents showed only its own
  // (often absent) count, so a parent of used-but-nested tags rendered blank. A
  // parent now shows the server's rolled-up `subtree_stats` entry (TEEDY-237: the
  // roll-up moved server-side to count each document once); a wholly unused subtree
  // has no entry there either.
  //
  //   parent (own: none)
  //   ├─ usedChild        (3 docs)
  //   └─ midParent (own: none)
  //      └─ deepUsed       (2 docs)
  //   lonelyParent (own: none)
  //   └─ unusedChild       (no docs)
  //   soloUsed             (5 docs, no children)
  //   soloUnused           (no docs, no children)
  function nestedNodes() {
    const mk = (key: string, label: string, children: unknown[] = []) =>
      ({ key, label, data: { id: key, name: label, color: '#111', parent: null }, children })
    return [
      mk('parent', 'parent', [
        mk('usedChild', 'usedChild'),
        mk('midParent', 'midParent', [mk('deepUsed', 'deepUsed')]),
      ]),
      mk('lonelyParent', 'lonelyParent', [mk('unusedChild', 'unusedChild')]),
      mk('soloUsed', 'soloUsed'),
      mk('soloUnused', 'soloUnused'),
    ]
  }

  const tagCounts = { usedChild: 3, deepUsed: 2, soloUsed: 5 }
  // What the server answers for this fixture: no document carries two of these tags.
  const subtreeCounts = { parent: 5, midParent: 2, usedChild: 3, deepUsed: 2, soloUsed: 5 }

  // Map a tag key → its rendered `.tag-count` text (or null when the row shows
  // no count badge). Every node is expanded so the whole subtree renders.
  function countByKey(wrapper: ReturnType<typeof mountPanel>): Record<string, string | null> {
    const out: Record<string, string | null> = {}
    for (const row of wrapper.findAll('.tag-tree-node[role="button"]')) {
      const key = row.find('.tag-name').text()
      const badge = row.find('.tag-count')
      out[key] = badge.exists() ? badge.text().trim() : null
    }
    return out
  }

  const allExpanded = { parent: true, midParent: true, lonelyParent: true }

  it('a parent of used (nested) tags shows the rolled-up sum, not blank', async () => {
    const wrapper = mountPanel(nestedNodes(), { tagCounts, subtreeCounts, expandedKeys: allExpanded })
    await flushPromises()
    const counts = countByKey(wrapper)
    // parent = usedChild(3) + midParent-subtree(deepUsed 2) = 5
    expect(counts.parent).toBe('5')
    // midParent = deepUsed(2)
    expect(counts.midParent).toBe('2')
  })

  it('leaves keep own counts; unused leaves stay blank', async () => {
    const wrapper = mountPanel(nestedNodes(), { tagCounts, subtreeCounts, expandedKeys: allExpanded })
    await flushPromises()
    const counts = countByKey(wrapper)
    expect(counts.usedChild).toBe('3')
    expect(counts.deepUsed).toBe('2')
    expect(counts.soloUsed).toBe('5')
    // Unused leaf: no badge (the reporter's accepted "no 0" behavior).
    expect(counts.soloUnused).toBeNull()
    expect(counts.unusedChild).toBeNull()
  })

  it('a parent whose whole subtree is unused stays blank (roll-up is 0)', async () => {
    const wrapper = mountPanel(nestedNodes(), { tagCounts, subtreeCounts, expandedKeys: allExpanded })
    await flushPromises()
    const counts = countByKey(wrapper)
    expect(counts.lonelyParent).toBeNull()
  })
})

describe('TagTreePanel — a parent counts each document once (TEEDY-237)', () => {
  // One document carries BOTH the parent and its child, a second only the child. A click on
  // the parent lists 2 documents; adding up the per-tag counts (1 + 2) says 3. The tree must
  // show the server's distinct subtree count instead.
  const nodes = () => {
    const mk = (key: string, children: unknown[] = []) =>
      ({ key, label: key, data: { id: key, name: key, color: '#111', parent: null }, children })
    return [mk('P', [mk('C')])]
  }

  function badge(wrapper: ReturnType<typeof mountPanel>, label: string): string | null {
    const row = wrapper.findAll('.tag-tree-node[role="button"]').find((r) => r.find('.tag-name').text() === label)
    const count = row?.find('.tag-count')
    return count?.exists() ? count.text().trim() : null
  }

  it('shows the distinct subtree count for a parent, not the sum of its tags', async () => {
    const wrapper = mountPanel(nodes(), {
      tagCounts: { P: 1, C: 2 },
      subtreeCounts: { P: 2, C: 2 },
      expandedKeys: { P: true },
      viewMode: 'tree',
    })
    await flushPromises()
    expect(badge(wrapper, 'P')).toBe('2')
    expect(badge(wrapper, 'C')).toBe('2')
  })

  it('facets view keeps the own count of a root (its children are co-occurrences, not sub-tags)', async () => {
    const mk = (key: string, children: unknown[] = []) =>
      ({ key, label: key, data: { id: key, name: key, color: '#111', parent: null, coCount: 1 }, children })
    const wrapper = mountPanel([mk('R', [mk('R__X')])], {
      tagCounts: { R: 4, X: 7 },
      subtreeCounts: { R: 9 },
      expandedKeys: { R: true },
      viewMode: 'facets',
    })
    await flushPromises()
    expect(badge(wrapper, 'R')).toBe('4')
  })
})

describe('TagTreePanel — overflow node is non-interactive (#12 blocker)', () => {
  // A single root with 25 co-occurring neighbours => 19 real + 1 overflow.
  function overflowFixture() {
    const tags: Tag[] = [{ id: 'r', name: 'root', color: '#111', parent: null }]
    const stats: Record<string, number> = { r: 100 }
    const pairs: CoOccurrencePair[] = []
    for (let i = 0; i < 25; i++) {
      const id = `n${i}`
      tags.push({ id, name: `n${i}`, color: '#000', parent: null })
      stats[id] = 1
      pairs.push({ tagA: 'r', tagB: id, count: i + 1 })
    }
    const { treeNodes } = useCoOccurrenceTree(ref(tags), ref(stats), ref(pairs))
    return treeNodes.value
  }

  it('renders the overflow node with the localized "…and K more" label', async () => {
    const nodes = overflowFixture()
    const wrapper = mountPanel(nodes, { expandedKeys: { r: true } })
    await flushPromises()
    const overflow = wrapper.find('.tag-tree-node.tag-overflow')
    expect(overflow.exists()).toBe(true)
    // 25 eligible, 19 shown => 6 hidden; stubbed t() returns "ui.facets_overflow:6".
    expect(overflow.text()).toContain('ui.facets_overflow:6')
  }, 15000)

  it('overflow node carries NO button role, tabindex, or aria-pressed', async () => {
    const nodes = overflowFixture()
    const wrapper = mountPanel(nodes, { expandedKeys: { r: true } })
    await flushPromises()
    const overflow = wrapper.find('.tag-tree-node.tag-overflow')
    expect(overflow.attributes('role')).toBeUndefined()
    expect(overflow.attributes('tabindex')).toBeUndefined()
    expect(overflow.attributes('aria-pressed')).toBeUndefined()
  }, 15000)

  it('click / enter / space on the overflow node emit NO selectTag', async () => {
    const nodes = overflowFixture()
    const wrapper = mountPanel(nodes, { expandedKeys: { r: true } })
    await flushPromises()
    const overflow = wrapper.find('.tag-tree-node.tag-overflow')

    await overflow.trigger('click')
    await overflow.trigger('keydown.enter')
    await overflow.trigger('keydown.space')

    expect(wrapper.emitted('selectTag')).toBeUndefined()
  }, 15000)

  it('a REAL child node still emits selectTag on click (guard is overflow-only)', async () => {
    const nodes = overflowFixture()
    const wrapper = mountPanel(nodes, { expandedKeys: { r: true } })
    await flushPromises()
    // Every interactive (role=button) node — roots + expanded real children.
    const interactive = wrapper.findAll('.tag-tree-node[role="button"]')
    expect(interactive.length).toBeGreaterThan(0)
    for (const el of interactive) await el.trigger('click')
    const emits = wrapper.emitted('selectTag') as Array<[string]> | undefined
    expect(emits).toBeTruthy()
    // At least one real compound child key was emitted…
    expect(emits!.some(([key]) => key.includes('__'))).toBe(true)
    // …and the overflow key was NEVER emitted (guard is overflow-only).
    expect(emits!.some(([key]) => key.startsWith('facet-overflow:'))).toBe(false)
  }, 15000)
})

describe('TagTreePanel — type-ahead tag search in tree mode (#323)', () => {
  function tag(id: string, name: string, parent: string | null = null): Tag {
    return { id, name, color: '#123456', parent }
  }
  function treeNode(t: Tag, children: unknown[] = []) {
    return { key: t.id, label: t.name, data: t, children }
  }
  // Tree mode: Finance > Invoices, Home > Car > Insurance, Loose. All collapsed.
  const finance = tag('p1', 'Finance')
  const invoices = tag('c1', 'Invoices', 'p1')
  const home = tag('p2', 'Home')
  const car = tag('p2a', 'Car', 'p2')
  const insurance = tag('c2', 'Insurance', 'p2a')
  const loose = tag('leaf', 'Loose')
  const treeNodes = [
    treeNode(finance, [treeNode(invoices)]),
    treeNode(home, [treeNode(car, [treeNode(insurance)])]),
    treeNode(loose),
  ]
  // Facets mode: flat roots with co-occurrence children (compound keys).
  const facetNodes = [
    { key: 'p1', label: 'Finance', data: { ...finance, docCount: 3 }, children: [
      { key: 'p1__c2', label: 'Insurance', data: { ...insurance, coCount: 1 }, children: [] },
    ] },
    { key: 'p2', label: 'Home', data: { ...home, docCount: 2 }, children: [] },
    { key: 'leaf', label: 'Loose', data: { ...loose, docCount: 1 }, children: [] },
  ]

  const FILTER = 'input.p-tree-filter-input'
  const names = (w: ReturnType<typeof mountPanel>) => w.findAll('.tag-name').map((e) => e.text())
  const treeExpanded = (w: ReturnType<typeof mountPanel>) =>
    w.findComponent({ name: 'Tree' }).props('expandedKeys') as Record<string, boolean>

  async function type(w: ReturnType<typeof mountPanel>, value: string) {
    await w.find(FILTER).setValue(value)
    await flushPromises()
  }

  it('tree mode offers a labelled filter box; facets mode offers none', async () => {
    const tree = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    const input = tree.find(FILTER)
    expect(input.exists()).toBe(true)
    expect(input.attributes('placeholder')).toBe('ui.tags_page.filter_placeholder')
    expect(input.attributes('aria-label')).toBe('ui.tags_page.filter_placeholder')

    const facets = mountPanel(facetNodes, { viewMode: 'facets' })
    await flushPromises()
    expect(facets.find(FILTER).exists()).toBe(false)
  })

  it('no filter box when there are no tags at all', async () => {
    const w = mountPanel([], { viewMode: 'tree' })
    await flushPromises()
    expect(w.find(FILTER).exists()).toBe(false)
    expect(w.text()).toContain('document.no_tags')
  })

  it('typing a nested tag name reveals it under its collapsed ancestors', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    expect(names(w)).not.toContain('Insurance')
    await type(w, 'INSUR')
    expect(names(w)).toEqual(['Home', 'Car', 'Insurance'])
  })

  it('a query matching a parent keeps its whole subtree (lenient filter)', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    await type(w, 'finance')
    expect(names(w)).toEqual(['Finance', 'Invoices'])
  })

  it('a query is literal text: dots and pluses are not patterns, counts are not names', async () => {
    const v12 = tag('v12', 'v1.2 notes')
    const v102 = tag('v102', 'v102 notes')
    const cpp = tag('cpp', 'c++')
    const w = mountPanel([treeNode(v12), treeNode(v102), treeNode(cpp)], {
      viewMode: 'tree',
      tagCounts: { v102: 7 },
    })
    await flushPromises()
    await type(w, 'v1.')
    expect(names(w)).toEqual(['v1.2 notes'])
    await type(w, 'c++')
    expect(names(w)).toEqual(['c++'])
    // The badge of v102 shows 7; the filter searches names only.
    await type(w, '7')
    expect(names(w)).toEqual([])
  })

  it('a query nothing matches shows the no-match message', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    await type(w, 'zzzz')
    expect(names(w)).toEqual([])
    expect(w.find('.p-tree-empty-message').text()).toBe('ui.tag_filter_no_match')
  })

  it('clicking a match during a search emits selectTag with its key', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    await type(w, 'insur')
    const row = w.findAll('.tag-tree-node').find((e) => e.text().includes('Insurance'))!
    await row.trigger('click')
    expect(w.emitted('selectTag')).toEqual([['c2']])
  })

  it('a store expansion arriving mid-search keeps the results open and returns on clear', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    await type(w, 'in')
    // Selecting Insurance makes the store expand its ancestors.
    await w.setProps({ expandedKeys: { p2: true, p2a: true } })
    await flushPromises()
    expect(treeExpanded(w)).toEqual({ p1: true, p2: true, p2a: true })
    expect(names(w)).toContain('Invoices')
    await type(w, '')
    expect(treeExpanded(w)).toEqual({ p2: true, p2a: true })
    expect(names(w)).toContain('Insurance')
    expect(names(w)).not.toContain('Invoices')
  })

  it('switching to facets mid-search shows the full facet list with no stale query', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    await type(w, 'insur')
    await w.setProps({ viewMode: 'facets', tagTreeNodes: facetNodes, expandedKeys: {} })
    await flushPromises()
    expect(names(w)).toEqual(['Finance', 'Home', 'Loose'])
  })

  it('wires the shared tag search text as the filter field', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()
    const filterBy = w.findComponent({ name: 'Tree' }).props('filterBy')
    expect(typeof filterBy).toBe('function')
    expect((filterBy as (n: unknown) => string)({ key: 'x', label: 'other', data: insurance })).toBe('Insurance')
  })

  // A mode switch ends the search: the remounted Tree starts with an empty box, so the
  // panel must not keep believing it is filtering (its snapshot would then swallow the
  // new mode's expansion and later "restore" a stale one).
  it('normal → expand → search → facets → normal → search → clear keeps box and expansion in step', async () => {
    const w = mountPanel(treeNodes, { viewMode: 'tree' })
    await flushPromises()

    // normal: the user opens Finance by hand
    await w.find('.p-tree-node-toggle-button').trigger('click')
    await flushPromises()
    expect(w.find<HTMLInputElement>(FILTER).element.value).toBe('')
    expect(treeExpanded(w)).toEqual({ p1: true })

    // search
    await type(w, 'insur')
    expect(w.find<HTMLInputElement>(FILTER).element.value).toBe('insur')
    expect(treeExpanded(w)).toEqual({ p1: true, p2: true, p2a: true })

    // facets (the parent swaps nodes and expansion together with the mode)
    await w.setProps({ viewMode: 'facets', tagTreeNodes: facetNodes, expandedKeys: { p1: true } })
    await flushPromises()
    expect(w.find(FILTER).exists()).toBe(false)
    expect(treeExpanded(w)).toEqual({ p1: true })
    expect(names(w)).toEqual(['Finance', 'Insurance', 'Home', 'Loose'])

    // back to normal: empty box, the store's tree expansion
    await w.setProps({ viewMode: 'tree', tagTreeNodes: treeNodes, expandedKeys: {} })
    await flushPromises()
    expect(w.find<HTMLInputElement>(FILTER).element.value).toBe('')
    expect(treeExpanded(w)).toEqual({})

    // search again
    await type(w, 'invo')
    expect(w.find<HTMLInputElement>(FILTER).element.value).toBe('invo')
    expect(treeExpanded(w)).toEqual({ p1: true, p2: true, p2a: true })

    // clear: back to the expansion from just before THIS search
    await type(w, '')
    expect(w.find<HTMLInputElement>(FILTER).element.value).toBe('')
    expect(treeExpanded(w)).toEqual({})
  })
})
