import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { ref, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import PrimeVue from 'primevue/config'
import AutoComplete from 'primevue/autocomplete'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import type { DocumentDetail } from '../../api/document'
import { DocumentKey } from './documentKey'

// The two document pickers of the view: the one that adds a relation, and the one that moves a file.

const api = vi.hoisted(() => ({
  listDocuments: vi.fn(),
  updateDocument: vi.fn(),
  moveFile: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('../../api/document', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/document')>()),
  listDocuments: api.listDocuments,
  updateDocument: api.updateDocument,
}))
vi.mock('../../api/file', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/file')>()),
  moveFile: api.moveFile,
}))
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
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: api.toast }) }))
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: vi.fn() }),
}))

import { chooseFileAction } from '../../testing/fileMenu'
import DocumentViewContent from './DocumentViewContent.vue'

const file = (id: string, name: string) => ({
  id,
  name,
  mimetype: 'text/plain',
  size: 1,
  version: 0,
  create_date: 0,
  creator: 'admin',
})

function makeDoc(overrides: Record<string, unknown> = {}): DocumentDetail {
  return {
    id: 'doc-1',
    title: 'Doc',
    language: 'eng',
    writable: true,
    relations: [],
    metadata: [],
    files: [file('f1', 'a.txt'), file('f2', 'b.txt')],
    ...overrides,
  } as unknown as DocumentDetail
}

const mounted: VueWrapper[] = []

function mountView(doc = makeDoc()) {
  const queryClient = new QueryClient()
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const docRef = ref(doc) as Ref<DocumentDetail | undefined>
  const wrapper = mount(DocumentViewContent, {
    attachTo: document.body,
    global: {
      plugins: [PrimeVue, [VueQueryPlugin, { queryClient }]],
      provide: { [DocumentKey as symbol]: docRef },
      stubs: { FileVersionsDialog: true, EmptyState: true, RouterLink: { template: '<a><slot /></a>' } },
      directives: { tooltip: {} },
    },
  })
  mounted.push(wrapper)
  const invalidated = () => invalidate.mock.calls.map(([filters]) => filters?.queryKey)
  return { wrapper, docRef, invalidate, invalidated }
}

type Wrapper = ReturnType<typeof mountView>['wrapper']

const found = (...ids: string[]) => ({ data: { documents: ids.map((id) => ({ id, title: id })) } })
const search = async (picker: VueWrapper, query: string) => {
  picker.vm.$emit('complete', { query })
  await flushPromises()
}
const choose = async (picker: VueWrapper, id: string) => {
  picker.vm.$emit('update:modelValue', { id, title: id })
  await flushPromises()
}
const suggested = (picker: VueWrapper) =>
  ((picker as VueWrapper).props() as { suggestions: { id: string }[] }).suggestions.map(({ id }) => id)
const buttonNamed = (wrapper: Wrapper, label: string) =>
  wrapper.findAllComponents(Button).find((button) => button.props('label') === label)!
const isDisabled = (button: VueWrapper) => (button.element as HTMLButtonElement).disabled

// The document query has no data while another document loads.
async function closeAndReopen(docRef: Ref<DocumentDetail | undefined>) {
  const doc = docRef.value
  docRef.value = undefined
  await flushPromises()
  docRef.value = doc
  await flushPromises()
}

function deferred<T = unknown>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.resetAllMocks()
  api.listDocuments.mockResolvedValue(found())
  api.updateDocument.mockResolvedValue({ data: {} })
  api.moveFile.mockResolvedValue({ data: {} })
})
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount()
})

describe('document view: adding a relation', () => {
  const picker = (wrapper: Wrapper) => wrapper.get('.relation-add').getComponent(AutoComplete)
  const add = (wrapper: Wrapper) => buttonNamed(wrapper, 'add')
  const related = [
    { id: 'out', title: 'Out', source: true, create_date: 0 },
    { id: 'in', title: 'In', source: false, create_date: 0 },
  ]

  it('offers the found documents except this one and those already linked either way', async () => {
    api.listDocuments.mockResolvedValue(found('doc-1', 'out', 'in', 'free'))
    const { wrapper } = mountView(makeDoc({ relations: related }))
    await search(picker(wrapper), '  tag:x ')
    expect(api.listDocuments.mock.calls).toEqual([[{ search: 'tag:x', limit: 10 }]])
    expect(suggested(picker(wrapper))).toEqual(['free'])
  })

  it('offers nothing for an empty query or after a failed search', async () => {
    api.listDocuments.mockResolvedValue(found('free'))
    const { wrapper } = mountView()
    await search(picker(wrapper), 'x')
    await search(picker(wrapper), '  ')
    expect(suggested(picker(wrapper))).toEqual([])
    expect(api.listDocuments, 'no request for an empty query').toHaveBeenCalledTimes(1)

    await search(picker(wrapper), 'x')
    expect(suggested(picker(wrapper))).toEqual(['free'])
    api.listDocuments.mockRejectedValue(new Error('500'))
    await search(picker(wrapper), 'xy')
    expect(suggested(picker(wrapper))).toEqual([])
  })

  it('is busy while it saves, and starts over afterwards', async () => {
    const save = deferred()
    api.updateDocument.mockReturnValue(save.promise)
    api.listDocuments.mockResolvedValue(found('free'))
    const { wrapper } = mountView(makeDoc({ relations: related }))
    expect(isDisabled(add(wrapper))).toBe(true)
    await search(picker(wrapper), 'x')
    await choose(picker(wrapper), 'free')
    expect(isDisabled(add(wrapper))).toBe(false)

    await add(wrapper).trigger('click')
    expect((api.updateDocument.mock.calls[0][1] as URLSearchParams).getAll('relations')).toEqual(['out', 'free'])
    expect(add(wrapper).props('loading')).toBe(true)

    save.resolve({ data: {} })
    await flushPromises()
    expect(add(wrapper).props('loading')).toBe(false)
    expect(picker(wrapper).props('modelValue')).toBeNull()
    expect(suggested(picker(wrapper))).toEqual([])
  })

  it('keeps the choice and the running save while the document is reloaded', async () => {
    const save = deferred()
    api.updateDocument.mockReturnValue(save.promise)
    const { wrapper, docRef } = mountView()
    await choose(picker(wrapper), 'free')
    await closeAndReopen(docRef)
    expect(picker(wrapper).props('modelValue')).toMatchObject({ id: 'free' })

    await add(wrapper).trigger('click')
    await closeAndReopen(docRef)
    expect(add(wrapper).props('loading')).toBe(true)
    save.resolve({ data: {} })
    await flushPromises()
    expect(add(wrapper).props('loading')).toBe(false)
  })

  it('shows the section to a reader only when there is a relation', () => {
    expect(mountView().wrapper.find('.doc-relations').exists()).toBe(true)
    expect(mountView(makeDoc({ writable: false })).wrapper.find('.doc-relations').exists()).toBe(false)
    const reader = mountView(makeDoc({ writable: false, relations: related })).wrapper
    expect(reader.findAll('.relation-row')).toHaveLength(2)
    expect(reader.find('.relation-add').exists()).toBe(false)
  })
})

describe('document view: moving a file', () => {
  const dialog = (wrapper: Wrapper) =>
    wrapper.findAllComponents(Dialog).find((candidate) => candidate.props('header') === 'ui.move_file')!
  const picker = (wrapper: Wrapper) => dialog(wrapper).getComponent(AutoComplete)
  const confirm = (wrapper: Wrapper) => buttonNamed(wrapper, 'ui.move_confirm')
  const open = async (wrapper: Wrapper, index = 0) => {
    const files = wrapper.findAll('.file-preview-card, .file-data-table tbody tr')
    await chooseFileAction(files[index].element, 'ui.move_file')
    expect(dialog(wrapper).props('visible')).toBe(true)
  }

  it('shows the answer to the newest query, without this document', async () => {
    const older = deferred()
    api.listDocuments.mockReturnValueOnce(older.promise).mockResolvedValueOnce(found('doc-1', 'newer'))
    const { wrapper } = mountView()
    await open(wrapper)
    await search(picker(wrapper), 'a')
    await search(picker(wrapper), 'ab')
    expect(api.listDocuments.mock.calls.map(([params]) => params.search)).toEqual(['a', 'ab'])
    expect(suggested(picker(wrapper))).toEqual(['newer'])

    older.resolve(found('older'))
    await flushPromises()
    expect(suggested(picker(wrapper))).toEqual(['newer'])
  })

  it('ignores an answer that arrives after the query was cleared', async () => {
    const pending = deferred()
    api.listDocuments.mockReturnValue(pending.promise)
    const { wrapper } = mountView()
    await open(wrapper)
    await search(picker(wrapper), 'a')
    await search(picker(wrapper), ' ')
    pending.resolve(found('late'))
    await flushPromises()
    expect(suggested(picker(wrapper))).toEqual([])
    expect(api.listDocuments).toHaveBeenCalledTimes(1)
  })

  it('starts empty when it is opened again, also for an answer to the earlier search', async () => {
    const pending = deferred()
    const { wrapper } = mountView()
    await open(wrapper)
    api.listDocuments.mockResolvedValueOnce(found('first')).mockReturnValueOnce(pending.promise)
    await search(picker(wrapper), 'a')
    await choose(picker(wrapper), 'first')
    await search(picker(wrapper), 'ab')

    await buttonNamed(wrapper, 'cancel').trigger('click')
    expect(dialog(wrapper).props('visible')).toBe(false)
    await open(wrapper, 1)
    expect(suggested(picker(wrapper))).toEqual([])
    expect(picker(wrapper).props('modelValue')).toBeNull()
    expect(isDisabled(confirm(wrapper))).toBe(true)

    pending.resolve(found('late'))
    await flushPromises()
    expect(suggested(picker(wrapper))).toEqual([])
  })

  it('closes as soon as the server has moved the file, before the refreshes are done', async () => {
    const move = deferred()
    api.moveFile.mockReturnValue(move.promise)
    const { wrapper, invalidate, invalidated } = mountView()
    invalidate.mockReturnValue(new Promise(() => {}))
    await open(wrapper, 1)
    await choose(picker(wrapper), 'target')
    await confirm(wrapper).trigger('click')
    expect(api.moveFile.mock.calls).toEqual([['f2', 'target']])
    expect(confirm(wrapper).props('loading')).toBe(true)
    expect(invalidated()).toEqual([])

    move.resolve({ data: {} })
    await flushPromises()
    expect(dialog(wrapper).props('visible')).toBe(false)
    expect(invalidated()).toEqual([['document', 'doc-1'], ['document', 'target'], ['documents']])

    await open(wrapper)
    expect(confirm(wrapper).props('loading')).toBe(false)
  })

  it('stays open with the choice when the server refuses', async () => {
    api.moveFile.mockRejectedValue(new Error('403'))
    const { wrapper, invalidated } = mountView()
    await open(wrapper)
    await choose(picker(wrapper), 'target')
    await confirm(wrapper).trigger('click')
    await flushPromises()
    expect(dialog(wrapper).props('visible')).toBe(true)
    expect(picker(wrapper).props('modelValue')).toMatchObject({ id: 'target' })
    expect(confirm(wrapper).props('loading')).toBe(false)
    expect(api.toast.mock.calls.map(([message]) => message.summary)).toEqual(['ui.failed_move_file'])
    expect(invalidated()).toEqual([])
  })

  it('is the same dialog for the list, and stays open while the document is reloaded', async () => {
    const { wrapper, docRef } = mountView()
    await wrapper.findAll('.file-view-toggle button')[1].trigger('click')
    expect(wrapper.find('.file-data-table').exists()).toBe(true)
    await open(wrapper, 1)
    await choose(picker(wrapper), 'target')

    await closeAndReopen(docRef)
    expect(dialog(wrapper).props('visible')).toBe(true)
    expect(picker(wrapper).props('modelValue')).toMatchObject({ id: 'target' })
    await confirm(wrapper).trigger('click')
    expect(api.moveFile.mock.calls).toEqual([['f2', 'target']])
  })
})
