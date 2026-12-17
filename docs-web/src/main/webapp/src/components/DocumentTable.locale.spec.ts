import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createRouter, createMemoryHistory } from 'vue-router'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import Tooltip from 'primevue/tooltip'
import DocumentTable from './DocumentTable.vue'
import type { DocumentListItem } from '../api/document'
import { i18n, setLocale } from '../i18n'
import { buildPrimeVueLocale, bindPrimeVueConfig } from '../primevueLocale'

// TEEDY-240 on the surface the ticket was filed against: a German UI showed the document
// list's date, its language column and its selection checkboxes' aria-labels in English.
// The table is mounted with the REAL vue-i18n instance and the REAL PrimeVue plugin bound
// the way main.ts binds it, then the locale is switched at runtime, so all three strings
// have to follow the switch without a remount.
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

// Noon UTC keeps the calendar day stable across runner timezones.
const CREATED = Date.UTC(2026, 8, 10, 12, 0, 0)

const row: DocumentListItem = {
  id: 'd1',
  title: 'Invoice',
  description: '',
  create_date: CREATED,
  update_date: CREATED,
  language: 'eng',
  file_id: 'f1',
  file_count: 1,
  tags: [],
  shared: false,
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(async () => {
  await setLocale('en')
})

async function mountTable() {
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
    props: { documents: [row], totalRecords: 1, rows: 20, first: 0, selectable: true },
    global: {
      plugins: [
        [PrimeVue, { theme: 'none', locale: buildPrimeVueLocale() }],
        i18n,
        router,
        [VueQueryPlugin, { queryClient: new QueryClient() }],
      ],
      directives: { tooltip: Tooltip },
      stubs: { FavoriteStar: { template: '<button />' } },
    },
  })
  bindPrimeVueConfig(
    (wrapper.vm.$primevue as unknown as { config: { locale: Record<string, unknown> } }).config,
  )
  await flushPromises()
  return wrapper
}

function cells(wrapper: Awaited<ReturnType<typeof mountTable>>) {
  const checkboxLabels = wrapper
    .findAll('input[type="checkbox"]')
    .map((input) => input.attributes('aria-label'))
  return {
    language: wrapper.find('.doc-lang').text(),
    dates: wrapper.findAll('.doc-meta').map((m) => m.text()),
    checkboxLabels,
  }
}

describe('DocumentTable follows a runtime UI-language switch (TEEDY-240)', () => {
  it('renders the date, the language column and the selection aria-labels in German', async () => {
    const wrapper = await mountTable()
    const en = cells(wrapper)
    expect(en.language).toBe('English')
    expect(en.dates).toContain('Sep 10, 2026')
    expect(en.checkboxLabels).toContain('All items unselected')
    expect(en.checkboxLabels).toContain('Row Unselected')

    await setLocale('de')
    await flushPromises()

    const de = cells(wrapper)
    expect(de.language).toBe('Englisch')
    expect(de.dates).toContain('10. Sept. 2026')
    expect(de.checkboxLabels).toContain('Alle Einträge nicht ausgewählt')
    expect(de.checkboxLabels).toContain('Zeile nicht ausgewählt')
    expect(de.checkboxLabels).not.toContain('All items unselected')
    expect(de.checkboxLabels).not.toContain('Row Unselected')
  })
})
