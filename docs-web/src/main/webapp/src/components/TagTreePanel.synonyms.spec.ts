import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import PrimeVue from 'primevue/config'
import TagTreePanel from './TagTreePanel.vue'
import { resetSynonymVisibility } from '../composables/useSynonymVisibility'
import type { Tag } from '../api/tag'

// Keys come back with their parameters, so an assertion can see WHICH list or count was passed.
vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (k: string, params?: Record<string, unknown>) =>
      params ? `${k}(${Object.values(params).join('|')})` : k,
  }),
}))

/**
 * Synonyms in the sidebar tag tree (#322): shown after the name, found by the tree search, and
 * explained when a node was found by one — without changing the name a screen reader announces.
 */

const modeOptions = [
  { label: 'AND', value: 'and' as const },
  { label: 'OR', value: 'or' as const },
]

function tag(id: string, name: string, synonyms: string[] = [], parent: string | null = null): Tag {
  return { id, name, color: '#123456', parent, synonyms }
}
function treeNode(t: Tag, children: unknown[] = []) {
  return { key: t.id, label: t.name, data: t, children }
}

const defekt = tag('d', 'defekt', ['kaputt', 'hin'])
const many = tag('m', 'Insurance', ['Assurance', 'Policy', 'Versicherung', 'Cover', 'Police'])
const plain = tag('p', 'Plain')
const home = tag('h', 'Home')
const broken = tag('b', 'broken', ['kaputtbar'], 'h')

function mountPanel(nodes: unknown[]) {
  return mount(TagTreePanel, {
    props: {
      tagMode: 'and',
      modeOptions,
      tagTreeNodes: nodes,
      expandedKeys: {},
      selectedTagIds: new Set<string>(),
      excludedTagIds: new Set<string>(),
      tagCounts: {},
      viewMode: 'tree',
    } as never,
    attachTo: document.body,
    global: { plugins: [[PrimeVue, { theme: 'none' }]] },
  })
}

type Panel = VueWrapper<InstanceType<typeof TagTreePanel>>

function row(w: Panel, name: string) {
  const found = w.findAll('.tag-tree-node').find((n) => n.find('.tag-name').text() === name)
  if (!found) throw new Error(`no node named ${name}`)
  return found
}

/** The name a screen reader computes from a node's content: its text minus aria-hidden parts. */
function nameFromContent(el: Element): string {
  let text = ''
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) text += child.textContent
    else if (child instanceof Element && child.getAttribute('aria-hidden') !== 'true') text += nameFromContent(child)
  }
  return text.replace(/\s+/g, ' ').trim()
}

const TOGGLE = '.synonym-toggle input'

async function type(w: Panel, value: string) {
  await w.find('input.p-tree-filter-input').setValue(value)
  await flushPromises()
}

describe('TagTreePanel — tag synonyms (#322)', () => {
  beforeEach(() => {
    localStorage.clear()
    resetSynonymVisibility()
    document.body.innerHTML = ''
  })

  it('shows a tag\'s synonyms after its name, muted, and nothing for a tag without', async () => {
    const w = mountPanel([treeNode(defekt), treeNode(plain)])
    await flushPromises()
    expect(row(w, 'defekt').find('.tag-synonyms').text()).toBe('= kaputt, hin')
    expect(row(w, 'Plain').find('.tag-synonyms').exists()).toBe(false)
    expect(row(w, 'Plain').text()).toBe('Plain')
  })

  it('shows at most three synonyms and counts the rest; the full list is in the tooltip', async () => {
    const w = mountPanel([treeNode(many)])
    await flushPromises()
    const syn = row(w, 'Insurance').find('.tag-synonyms')
    expect(syn.text()).toBe('= Assurance, Policy, Versicherung ui.tag_tree.synonyms_more(2)')
    expect(syn.attributes('title')).toBe('Assurance, Policy, Versicherung, Cover, Police')
  })

  it('exactly three synonyms are all shown, with no count', async () => {
    const three = tag('t', 'Three', ['one', 'two', 'three'])
    const w = mountPanel([treeNode(three)])
    await flushPromises()
    expect(row(w, 'Three').find('.tag-synonyms').text()).toBe('= one, two, three')
  })

  it('offers the "Show synonyms" switch only when some tag in the tree has synonyms', async () => {
    const none = mountPanel([treeNode(plain), treeNode(home)])
    await flushPromises()
    expect(none.find('.synonym-toggle').exists()).toBe(false)

    // A synonym on a NESTED tag still counts.
    const nested = mountPanel([treeNode(plain), treeNode(home, [treeNode(broken)])])
    await flushPromises()
    const toggle = nested.find(TOGGLE)
    expect(toggle.exists()).toBe(true)
    expect((toggle.element as HTMLInputElement).checked).toBe(true)
    // A labelled switch: its label names it.
    const label = nested.find('.synonym-toggle label')
    expect(label.text()).toBe('ui.tag_tree.show_synonyms')
    expect(label.attributes('for')).toBe(toggle.attributes('id'))
  })

  it('the switch hides the synonyms', async () => {
    const w = mountPanel([treeNode(defekt)])
    await flushPromises()
    await w.find(TOGGLE).setValue(false)
    expect(row(w, 'defekt').find('.tag-synonyms').exists()).toBe(false)
  })

  it('ONE switch: flipping it in one mounted tree redraws another', async () => {
    // The sidebar and its copy in the mobile drawer are mounted at the same time.
    const a = mountPanel([treeNode(defekt)])
    const b = mountPanel([treeNode(defekt)])
    await flushPromises()
    expect(row(b, 'defekt').find('.tag-synonyms').exists()).toBe(true)
    await a.find(TOGGLE).setValue(false)
    await flushPromises()
    expect(row(b, 'defekt').find('.tag-synonyms').exists()).toBe(false)
    expect((b.find(TOGGLE).element as HTMLInputElement).checked).toBe(false)
  })

  it('the tree search finds a tag by a synonym and says so — even with synonyms hidden', async () => {
    const w = mountPanel([treeNode(defekt), treeNode(plain), treeNode(home, [treeNode(broken)])])
    await flushPromises()
    await w.find(TOGGLE).setValue(false)
    await type(w, 'kaputt')
    const names = w.findAll('.tag-name').map((e) => e.text())
    // "broken" is found by its synonym "kaputtbar" under its collapsed parent.
    expect(names).toEqual(['defekt', 'Home', 'broken'])
    expect(row(w, 'defekt').find('.tag-via').text()).toBe('ui.tag_menu.via(kaputt)')
    expect(row(w, 'broken').find('.tag-via').text()).toBe('ui.tag_menu.via(kaputtbar)')
    // Home is only kept as broken's ancestor: it matched nothing, so it claims nothing.
    expect(row(w, 'Home').find('.tag-via').exists()).toBe(false)
  })

  it('the via note keeps its full text in a tooltip, for when the row is too narrow to show it', async () => {
    const w = mountPanel([treeNode(defekt)])
    await flushPromises()
    await type(w, 'kaputt')
    const via = row(w, 'defekt').find('.tag-via')
    expect(via.attributes('title')).toBe('ui.tag_menu.via(kaputt)')
  })

  it('no "via" note when the tag was found by its own name, nor once the search is cleared', async () => {
    const w = mountPanel([treeNode(defekt)])
    await flushPromises()
    await type(w, 'def')
    expect(row(w, 'defekt').find('.tag-via').exists()).toBe(false)
    await type(w, 'hin')
    expect(row(w, 'defekt').find('.tag-via').exists()).toBe(true)
    await type(w, '')
    expect(row(w, 'defekt').find('.tag-via').exists()).toBe(false)
  })

  it('a node is still announced by its tag name; the synonyms are its description', async () => {
    const w = mountPanel([treeNode(defekt)])
    await flushPromises()
    const button = row(w, 'defekt').element
    expect(button.getAttribute('role')).toBe('button')
    expect(nameFromContent(button)).toBe('defekt')
    const describedBy = button.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const description = document.getElementById(describedBy!)
    expect(description).not.toBeNull()
    expect(button.contains(description)).toBe(false)
    expect(description!.textContent).toBe('ui.tag_tree.synonyms_sr(kaputt, hin)')
  })

  it('a node with no synonyms has no description', async () => {
    const w = mountPanel([treeNode(plain)])
    await flushPromises()
    expect(row(w, 'Plain').attributes('aria-describedby')).toBeUndefined()
  })
})
