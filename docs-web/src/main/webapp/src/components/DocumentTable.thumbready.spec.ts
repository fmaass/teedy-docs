import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import Tooltip from 'primevue/tooltip'
import DocumentTable from './DocumentTable.vue'
import type { DocumentListItem } from '../api/document'
import { markThumbnailGenerated, resetThumbnailGenerations } from '../api/file'

// #343 — a list row that drew the stand-in for a thumbnail still being generated must ask again
// once it exists. The real getFileUrl runs here (DocumentTable.spec.ts stubs it), so the row's src
// is what a browser would request.
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))
vi.mock('../api/tag', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/tag')>()
  return {
    ...actual,
    listTags: vi.fn().mockResolvedValue({ data: { tags: [] } }),
    getTagStats: vi.fn().mockResolvedValue({ data: { stats: {} } }),
    getTagFacets: vi.fn().mockResolvedValue({ data: { facets: {}, total: 0 } }),
    getTagCoOccurrence: vi.fn().mockResolvedValue({ data: { pairs: [] } }),
  }
})

const row = (id: string, fileId: string): DocumentListItem => ({
  id,
  title: id,
  description: '',
  create_date: 0,
  update_date: 0,
  language: 'eng',
  file_id: fileId,
  file_count: 1,
  tags: [],
  shared: false,
})

beforeEach(() => {
  setActivePinia(createPinia())
  resetThumbnailGenerations()
})

describe('DocumentTable — thumbnail generated late (#343)', () => {
  it.each([false, true])('re-points only that row at a new URL (selectable=%s)', async (selectable) => {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/document', name: 'documents', component: { template: '<div />' } },
        { path: '/document/view/:id', name: 'document-view', component: { template: '<div />' } },
      ],
    })
    router.push('/document')
    await router.isReady()
    const wrapper = mount(DocumentTable, {
      props: { documents: [row('d1', 'f1'), row('d2', 'f2')], totalRecords: 2, rows: 20, first: 0, selectable },
      global: {
        plugins: [[PrimeVue, { theme: 'none' }], router, [VueQueryPlugin, { queryClient: new QueryClient() }]],
        directives: { tooltip: Tooltip },
        stubs: { FavoriteStar: { template: '<button />' } },
      },
    })
    // Settled first, so nothing but the generation record can re-render the row below.
    await flushPromises()
    const srcs = () => wrapper.findAll('.doc-thumb img').map((img) => img.attributes('src'))
    expect(srcs()).toEqual(['api/file/f1/data?size=thumb', 'api/file/f2/data?size=thumb'])

    markThumbnailGenerated('f1')
    await flushPromises()
    expect(srcs()).toEqual(['api/file/f1/data?size=thumb&g=1', 'api/file/f2/data?size=thumb'])
  })
})
