import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { createRouter, createMemoryHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { createPinia } from 'pinia'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'
import type { Tag } from '../../api/tag'
import TagTreePanel from '../../components/TagTreePanel.vue'
import { resetSynonymVisibility } from '../../composables/useSynonymVisibility'

// #322: synonyms on the tag page's tree — the same rendering, switch and search as the sidebar's.

const TAGS: Tag[] = [
  { id: 'tag-d', name: 'defekt', color: '#111111', parent: null, synonyms: ['kaputt', 'hin'] },
  { id: 'tag-p', name: 'Plain', color: '#222222', parent: null, synonyms: [] },
  { id: 'tag-c', name: 'broken', color: '#333333', parent: 'tag-p', synonyms: ['kaputtbar'] },
]
const PLAIN_TAGS: Tag[] = [
  { id: 'tag-p', name: 'Plain', color: '#222222', parent: null, synonyms: [] },
]
const STATS: Record<string, number> = {}

const tagApiMock = vi.hoisted(() => ({
  listTags: vi.fn(),
  createTag: vi.fn(),
  getTagStats: vi.fn(),
  // #298 parts 1+2 added the maintenance reads to this page. They are stubbed here rather than
  // asserted on — the delete affordances have their own spec (TagList.maintenance.spec.ts); this
  // one stays about the counts.
  getTagMaintenance: vi.fn(),
  deleteTagSubtree: vi.fn(),
  deleteUnusedTags: vi.fn(),
  // Since #324 the compact create row hosts the icon field, so every mount of this page reads
  // the uploaded icon set.
  listTagIcons: vi.fn().mockResolvedValue({ data: { icons: [] } }),
}))
vi.mock('../../api/tag', () => tagApiMock)

import TagList from './TagList.vue'

const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', name: 'home', component: { template: '<div/>' } },
    { path: '/tags', name: 'tags', component: { template: '<div/>' } },
    { path: '/tags/:id', name: 'tag-edit', component: { template: '<div/>' }, props: true },
  ],
})

async function mountList() {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  router.push('/tags')
  await router.isReady()
  const wrapper = mount(TagList, {
    global: {
      // Pinia: the create card reads the signed-in username from the auth store (#306) to show
      // the owner grant the server will create. A real, empty store answers "nobody", which is
      // all this spec's tree assertions need.
      plugins: [i18n, router, createPinia(), PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
    },
  })
  await flushPromises()
  return wrapper
}

function node(wrapper: Awaited<ReturnType<typeof mountList>>, name: string) {
  const found = wrapper.findAll('.tag-node').find((n) => n.find('.tag-label').text() === name)
  if (!found) throw new Error(`no node named ${name}`)
  return found
}

const TOGGLE = '.synonym-toggle input'

describe('TagList — tag synonyms in the management tree (#322)', () => {
  beforeEach(() => {
    localStorage.clear()
    resetSynonymVisibility()
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    tagApiMock.createTag.mockReset().mockResolvedValue({ data: { id: 'new' } })
    tagApiMock.getTagStats.mockReset().mockResolvedValue({ data: { stats: STATS } })
    tagApiMock.getTagMaintenance.mockReset().mockResolvedValue({ data: { tags: [] } })
    tagApiMock.deleteTagSubtree.mockReset()
    tagApiMock.deleteUnusedTags.mockReset()
  })

  it("shows a tag's synonyms after its name and nothing for a tag without", async () => {
    const wrapper = await mountList()
    expect(node(wrapper, 'defekt').find('.tag-synonyms').text()).toBe('= kaputt, hin')
    expect(node(wrapper, 'Plain').find('.tag-synonyms').exists()).toBe(false)
  })

  it('offers the switch only when some tag has synonyms', async () => {
    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: PLAIN_TAGS } })
    const none = await mountList()
    expect(none.find('.synonym-toggle').exists()).toBe(false)
    none.unmount()

    tagApiMock.listTags.mockReset().mockResolvedValue({ data: { tags: TAGS } })
    const some = await mountList()
    expect(some.find('.synonym-toggle label').text()).toBe('Show synonyms')
  })

  it('flipping the switch here redraws the sidebar tree too', async () => {
    const page = await mountList()
    const sidebar = mount(TagTreePanel, {
      props: {
        tagMode: 'and',
        modeOptions: [],
        tagTreeNodes: [{ key: 'tag-d', label: 'defekt', data: TAGS[0], children: [] }],
        expandedKeys: {},
        selectedTagIds: new Set<string>(),
        excludedTagIds: new Set<string>(),
        tagCounts: {},
      } as never,
      global: { plugins: [createI18n({ legacy: false, locale: 'en', messages: { en } }), PrimeVue] },
    })
    await flushPromises()
    expect(sidebar.find('.tag-synonyms').exists()).toBe(true)
    await page.find(TOGGLE).setValue(false)
    await flushPromises()
    expect(node(page, 'defekt').find('.tag-synonyms').exists()).toBe(false)
    expect(sidebar.find('.tag-synonyms').exists()).toBe(false)
  })

  it('the tree search finds a tag by a synonym and says so, even with synonyms hidden', async () => {
    const wrapper = await mountList()
    await wrapper.find(TOGGLE).setValue(false)
    await wrapper.find('input.p-tree-filter-input').setValue('kaputt')
    await flushPromises()
    const labels = wrapper.findAll('.tag-label').map((e) => e.text())
    expect(labels).toEqual(['defekt', 'Plain', 'broken'])
    expect(node(wrapper, 'defekt').find('.tag-via').text()).toBe('(via kaputt)')
    expect(node(wrapper, 'broken').find('.tag-via').text()).toBe('(via kaputtbar)')
    expect(node(wrapper, 'Plain').find('.tag-via').exists()).toBe(false)
  })

  it('the via note keeps its full text in a tooltip, for when the row is too narrow to show it', async () => {
    const wrapper = await mountList()
    await wrapper.find('input.p-tree-filter-input').setValue('kaputt')
    await flushPromises()
    expect(node(wrapper, 'defekt').find('.tag-via').attributes('title')).toBe('(via kaputt)')
  })

  it('the name keeps its full text in a tooltip, for when a phone row cuts it short', async () => {
    const wrapper = await mountList()
    expect(node(wrapper, 'defekt').find('.tag-label').attributes('title')).toBe('defekt')
    expect(node(wrapper, 'Plain').find('.tag-label').attributes('title')).toBe('Plain')
  })

  it('the tree item is still named by the tag alone; the synonyms travel as hidden text', async () => {
    const wrapper = await mountList()
    const item = node(wrapper, 'defekt').element.closest('[role="treeitem"]')!
    expect(item.getAttribute('aria-label')).toBe('defekt')
    const visible = node(wrapper, 'defekt').find('.tag-synonyms')
    expect(visible.attributes('aria-hidden')).toBe('true')
    expect(node(wrapper, 'defekt').find('.tag-synonyms-sr').text()).toBe('Synonyms: kaputt, hin')
  })
})
