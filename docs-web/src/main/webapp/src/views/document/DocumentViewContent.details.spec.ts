import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import PrimeVue from 'primevue/config'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import type { DocumentDetail } from '../../api/document'
import { DocumentKey } from './documentKey'

vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'document-view-content', params: { id: 'doc-1' }, query: {} }),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('../../components/PdfViewer.vue', () => ({
  default: { name: 'PdfViewer', render: () => null },
}))
vi.mock('vue-i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-i18n')>()),
  useI18n: () => ({ t: (k: string) => k }),
}))
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: vi.fn() }) }))
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: vi.fn() }),
}))

import DocumentViewContent from './DocumentViewContent.vue'

beforeEach(() => setActivePinia(createPinia()))

function makeDoc(overrides: Record<string, unknown>): DocumentDetail {
  return {
    id: 'doc-1',
    title: 'Doc',
    writable: false,
    relations: [],
    files: [],
    ...overrides,
  } as unknown as DocumentDetail
}

function mountView(overrides: Record<string, unknown>) {
  const docRef = ref(makeDoc(overrides))
  const wrapper = mount(DocumentViewContent, {
    global: {
      plugins: [PrimeVue, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      provide: { [DocumentKey as symbol]: docRef },
      stubs: { FileVersionsDialog: true, EmptyState: true, RouterLink: true },
      directives: { tooltip: {} },
    },
  })
  return { wrapper, docRef }
}

type Wrapper = ReturnType<typeof mountView>['wrapper']
const metadata = (wrapper: Wrapper) => {
  const values = wrapper.findAll('.metadata-value').map((value) => value.text())
  return wrapper.findAll('.metadata-name').map((name, index) => [name.text(), values[index]])
}

describe('document view: description', () => {
  it('renders the formatting of the description and drops what could run code', () => {
    const { wrapper } = mountView({
      description:
        '<p>Read <strong>this</strong></p><ol><li>one</li></ol><img src="x" onerror="alert(1)"><script>alert(2)</scr' +
        'ipt>',
    })
    const description = wrapper.get('.doc-description')
    expect(description.get('strong').text()).toBe('this')
    expect(description.get('ol > li').text()).toBe('one')
    expect(description.get('img').attributes('onerror')).toBeUndefined()
    expect(description.find('script').exists()).toBe(false)
  })

  it('follows the document, and is left out when there is no text', async () => {
    const { wrapper, docRef } = mountView({ description: '<p>first</p>' })
    docRef.value = makeDoc({ description: '<p>second</p>' })
    await wrapper.vm.$nextTick()
    expect(wrapper.get('.doc-description').text()).toBe('second')

    docRef.value = makeDoc({ description: '' })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.doc-description').exists()).toBe(false)
  })
})

describe('document view: custom fields', () => {
  it('shows every field with a value in the format of its type', async () => {
    const { wrapper, docRef } = mountView({
      metadata: [
        { id: 'm1', name: 'Text', type: 'STRING', value: 'abc' },
        { id: 'm2', name: 'Zero', type: 'INTEGER', value: 0 },
        { id: 'm3', name: 'On', type: 'BOOLEAN', value: true },
        { id: 'm4', name: 'Off', type: 'BOOLEAN', value: false },
        { id: 'm5', name: 'Day', type: 'DATE', value: Date.UTC(2026, 0, 15, 12) },
        { id: 'm6', name: 'Empty', type: 'STRING', value: '' },
        { id: 'm7', name: 'Null', type: 'STRING', value: null },
        { id: 'm8', name: 'Unset', type: 'STRING' },
      ],
    })
    expect(metadata(wrapper)).toEqual([
      ['Text', 'abc'],
      ['Zero', '0'],
      ['On', 'yes'],
      ['Off', 'no'],
      ['Day', 'Jan 15, 2026'],
    ])

    docRef.value = makeDoc({ metadata: [{ id: 'm1', name: 'Text', type: 'STRING', value: 'changed' }] })
    await wrapper.vm.$nextTick()
    expect(metadata(wrapper)).toEqual([['Text', 'changed']])
  })

  it('shows no heading when no field has a value', () => {
    expect(mountView({}).wrapper.find('.doc-metadata').exists()).toBe(false)
    const empty = mountView({ metadata: [{ id: 'm1', name: 'Text', type: 'STRING', value: '' }] })
    expect(empty.wrapper.find('.doc-metadata').exists()).toBe(false)
  })
})
