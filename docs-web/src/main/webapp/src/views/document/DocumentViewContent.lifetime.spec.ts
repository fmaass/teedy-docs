import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, h, provide, ref, type Ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import PrimeVue from 'primevue/config'
import { QueryClient, VueQueryPlugin, useQuery } from '@tanstack/vue-query'
import { DocumentKey } from './documentKey'
import type { DocumentDetail } from '../../api/document'
import { POLL_INTERVAL_MS } from '../../utils/fileProcessing'

// The file area renders only one of its two modes at a time, and the whole area disappears while
// another document loads. These tests fix which state outlives that: an order being saved, an
// image being processed, an upload waiting for an answer. Losing any of it is silent, because the
// area still renders and only a later action goes wrong.

const api = vi.hoisted(() => ({
  enqueue: vi.fn(),
  cancelPreviews: vi.fn(),
  reprioritize: vi.fn(),
  clearUploadBar: vi.fn(),
  getFileList: vi.fn(),
  renameFile: vi.fn(),
  reorderFiles: vi.fn(),
  uploadFile: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'document-view-content', params: { id: 'doc-1' }, query: {} }),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('../../api/file', () => ({
  buildFileLink: (d: string, fid: string) => `https://app/#/document/view/${d}/content?file=${fid}`,
  getFileUrl: (id: string) => `/api/file/${id}/data`,
  getFileList: api.getFileList,
  setRotation: vi.fn(),
  deleteFile: vi.fn(),
  moveFile: vi.fn(),
  renameFile: api.renameFile,
  reorderFiles: api.reorderFiles,
  uploadFile: api.uploadFile,
}))
vi.mock('../../composables/usePreviewQueue', () => ({
  usePreviewQueue: () => ({ enqueue: api.enqueue, cancel: api.cancelPreviews, reprioritize: api.reprioritize }),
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

let objectUrlCounter = 0
const revokeObjectURL = vi.fn()
const stubbedUrl = { ...URL, createObjectURL: () => `blob:${++objectUrlCounter}`, revokeObjectURL }
vi.stubGlobal('URL', stubbedUrl)

import DataTable from 'primevue/datatable'
import Select from 'primevue/select'
import { chooseFileAction } from '../../testing/fileMenu'
import DocumentViewContent from './DocumentViewContent.vue'
import FileConflictDialog from '../../components/FileConflictDialog.vue'

function file(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { id, name, mimetype: 'text/plain', size: 1, version: 0, create_date: 0, creator: 'admin', ...extra }
}

function makeDoc(overrides: Record<string, unknown> = {}): DocumentDetail {
  return {
    id: 'doc-1',
    title: 'Doc',
    language: 'eng',
    writable: true,
    description: '',
    tags: [],
    relations: [],
    metadata: [],
    file_id: null,
    file_count: 0,
    files: [],
    ...overrides,
  } as unknown as DocumentDetail
}

const global = {
  stubs: {
    FileUpload: {
      name: 'FileUpload',
      props: ['disabled'],
      template: '<div class="upload-stub" />',
      methods: { clear: api.clearUploadBar },
    },
    CameraCaptureButton: true,
    UploadProgressList: true,
    FileVersionsDialog: true,
    EmptyState: true,
    RouterLink: { template: '<a><slot /></a>' },
  },
  directives: { tooltip: {} },
}

const mounted: VueWrapper[] = []

function mountView(doc: DocumentDetail) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
  const docRef = ref(doc) as Ref<DocumentDetail | undefined>
  const wrapper = mount(DocumentViewContent, {
    // Focus only moves on elements that are in the document.
    attachTo: document.body,
    global: {
      ...global,
      plugins: [PrimeVue, [VueQueryPlugin, { queryClient }]],
      provide: { [DocumentKey as symbol]: docRef },
    },
  })
  mounted.push(wrapper)
  return { wrapper, docRef, invalidate }
}

type Wrapper = ReturnType<typeof mountView>['wrapper']

const tileNames = (wrapper: Wrapper) =>
  wrapper.findAll('.file-preview-grid .file-preview-label').map((label) => label.text())
const rowNames = (wrapper: Wrapper) =>
  wrapper.findAll('.file-data-table .file-name-text').map((name) => name.text())

async function showMode(wrapper: Wrapper, mode: 'grid' | 'list') {
  await wrapper.findAll('.file-view-toggle button')[mode === 'grid' ? 0 : 1].trigger('click')
  expect(wrapper.find('.file-preview-grid').exists()).toBe(mode === 'grid')
  expect(wrapper.find('.file-data-table').exists()).toBe(mode === 'list')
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
  objectUrlCounter = 0
  vi.clearAllMocks()
  api.enqueue.mockImplementation(() => Promise.resolve(new Blob(['raster'])))
  api.getFileList.mockResolvedValue([])
  api.renameFile.mockResolvedValue({ data: {} })
  api.reorderFiles.mockResolvedValue({ data: { status: 'ok' } })
  api.uploadFile.mockResolvedValue({ data: { status: 'ok' } })
})

afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount()
})

describe('file area: switching between grid and list', () => {
  const threeFiles = () => [
    file('f1', 'charlie.txt', { size: 300 }),
    file('f2', 'alpha.txt', { size: 100 }),
    file('f3', 'bravo.txt', { size: 200 }),
  ]

  const gridSort = (wrapper: Wrapper) =>
    wrapper.findAllComponents(Select).find((select) => select.classes().includes('grid-sort-select'))!

  async function dragFirstTileToEnd(wrapper: Wrapper) {
    const cards = wrapper.findAll('.file-preview-card')
    await cards[0].get('.file-card-drag-handle').trigger('mousedown')
    await cards[0].trigger('dragstart')
    await cards[2].trigger('dragover')
    await cards[2].trigger('drop')
  }

  it('keeps the sort chosen in the grid', async () => {
    const { wrapper } = mountView(makeDoc({ files: threeFiles() }))
    gridSort(wrapper).vm.$emit('update:modelValue', 'size:asc')
    await wrapper.vm.$nextTick()
    expect(tileNames(wrapper)).toEqual(['alpha.txt', 'bravo.txt', 'charlie.txt'])

    await showMode(wrapper, 'list')
    expect(rowNames(wrapper), 'the list does not take over the grid sort').toEqual([
      'charlie.txt',
      'alpha.txt',
      'bravo.txt',
    ])

    await showMode(wrapper, 'grid')
    expect(tileNames(wrapper)).toEqual(['alpha.txt', 'bravo.txt', 'charlie.txt'])
    expect(gridSort(wrapper).props('modelValue')).toBe('size:asc')
  })

  it('starts the list afresh, without its earlier filter', async () => {
    const { wrapper } = mountView(makeDoc({ files: threeFiles() }))
    await showMode(wrapper, 'list')
    await wrapper.get('input.file-filter-input').setValue('alpha')
    expect(rowNames(wrapper)).toEqual(['alpha.txt'])

    await showMode(wrapper, 'grid')
    await showMode(wrapper, 'list')
    expect(rowNames(wrapper)).toEqual(['charlie.txt', 'alpha.txt', 'bravo.txt'])
  })

  it('keeps a new grid order and its lock until the save is answered', async () => {
    const save = deferred()
    api.reorderFiles.mockReturnValue(save.promise)
    const { wrapper } = mountView(makeDoc({ files: threeFiles() }))
    await dragFirstTileToEnd(wrapper)

    await showMode(wrapper, 'list')
    await showMode(wrapper, 'grid')
    expect(tileNames(wrapper)).toEqual(['alpha.txt', 'bravo.txt', 'charlie.txt'])
    expect(wrapper.findAll('.file-card-drag-handle'), 'no second drag while saving').toHaveLength(0)

    save.resolve({ data: { status: 'ok' } })
    await flushPromises()
    expect(tileNames(wrapper)).toEqual(['alpha.txt', 'bravo.txt', 'charlie.txt'])
    expect(wrapper.findAll('.file-card-drag-handle')).toHaveLength(3)
  })

  it('restores the earlier grid order when the save fails while the list is shown', async () => {
    const save = deferred()
    api.reorderFiles.mockReturnValue(save.promise)
    const { wrapper } = mountView(makeDoc({ files: threeFiles() }))
    await dragFirstTileToEnd(wrapper)
    expect(tileNames(wrapper)).toEqual(['alpha.txt', 'bravo.txt', 'charlie.txt'])

    await showMode(wrapper, 'list')
    save.reject(new Error('500'))
    await flushPromises()

    await showMode(wrapper, 'grid')
    expect(tileNames(wrapper)).toEqual(['charlie.txt', 'alpha.txt', 'bravo.txt'])
    expect(wrapper.findAll('.file-card-drag-handle')).toHaveLength(3)
  })
})

describe('file area: switching modes while an image is processed', () => {
  const image = (processing: boolean) => file('img-1', 'a.jpg', { mimetype: 'image/jpeg', processing })

  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('keeps the previews and the running poll, and shows the finished image on return', async () => {
    const { wrapper } = mountView(makeDoc({ files: [image(true)] }))
    await flushPromises()
    expect(wrapper.get('.rotatable-image').attributes('src')).toBe('blob:1')
    expect(api.enqueue).toHaveBeenCalledTimes(1)
    api.cancelPreviews.mockClear()

    await showMode(wrapper, 'list')
    await showMode(wrapper, 'grid')
    await flushPromises()
    expect(api.enqueue, 'a mode switch requests no preview again').toHaveBeenCalledTimes(1)
    expect(api.cancelPreviews).not.toHaveBeenCalled()
    expect(revokeObjectURL).not.toHaveBeenCalled()
    expect(wrapper.get('.rotatable-image').attributes('src')).toBe('blob:1')

    await showMode(wrapper, 'list')
    api.getFileList.mockResolvedValue([image(false)])
    await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
    await flushPromises()
    expect(api.getFileList, 'the poll runs on while the list is shown').toHaveBeenCalledTimes(1)
    expect(api.enqueue).toHaveBeenCalledTimes(2)
    expect(revokeObjectURL.mock.calls).toEqual([['blob:1']])

    await showMode(wrapper, 'grid')
    expect(wrapper.get('.rotatable-image').attributes('src')).toBe('blob:2')
  })
})

describe('file area: image previews', () => {
  const image = (id: string, extra: Record<string, unknown> = {}) =>
    file(id, `${id}.jpg`, { mimetype: 'image/jpeg', ...extra })
  const requested = () => api.enqueue.mock.calls.map(([id]) => id)

  it('loads a picture first once its card comes into view, until the view is closed', async () => {
    const observers: { targets: string[]; show: (id: string) => void; disconnect: () => void }[] = []
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        targets: string[] = []
        disconnect = vi.fn()
        constructor(private callback: (entries: unknown[]) => void) {
          observers.push(this)
        }
        observe(card: HTMLElement) {
          this.targets.push(card.dataset.fileId!)
        }
        show(id: string) {
          this.callback([{ isIntersecting: true, target: { dataset: { fileId: id } } }])
        }
      },
    )
    try {
      const { wrapper } = mountView(makeDoc({ files: [image('i1'), image('i2')] }))
      await flushPromises()
      const observer = observers.at(-1)!
      expect(new Set(observer.targets)).toEqual(new Set(['i1', 'i2']))
      observer.show('i2')
      expect(api.reprioritize.mock.calls).toEqual([['i2', 0]])
      expect(observer.disconnect).not.toHaveBeenCalled()
      wrapper.unmount()
      expect(observer.disconnect).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      vi.stubGlobal('URL', stubbedUrl)
    }
  })

  it('keeps the pictures when only the order of the files changes', async () => {
    const { wrapper, docRef } = mountView(makeDoc({ files: [image('i1'), image('i2')] }))
    await flushPromises()
    api.cancelPreviews.mockClear()
    docRef.value = makeDoc({ files: [image('i2'), image('i1')] })
    await flushPromises()
    expect(tileNames(wrapper)).toEqual(['i2.jpg', 'i1.jpg'])
    expect(requested()).toEqual(['i1', 'i2'])
    expect(api.cancelPreviews).not.toHaveBeenCalled()
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('loads again when a file is removed, and gives every picture back on closing', async () => {
    const { wrapper, docRef } = mountView(makeDoc({ files: [image('i1'), image('i2')] }))
    await flushPromises()
    docRef.value = makeDoc({ files: [image('i2')] })
    await flushPromises()
    expect(revokeObjectURL.mock.calls).toEqual([['blob:1'], ['blob:2']])
    expect(requested()).toEqual(['i1', 'i2', 'i2'])
    expect(wrapper.get('.rotatable-image').attributes('src')).toBe('blob:3')

    api.cancelPreviews.mockClear()
    wrapper.unmount()
    expect(api.cancelPreviews).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL.mock.calls.at(-1)).toEqual(['blob:3'])
  })

  it('ignores the answer of a poll that arrives after closing', async () => {
    vi.useFakeTimers()
    try {
      const poll = deferred()
      api.getFileList.mockReturnValue(poll.promise)
      const { wrapper } = mountView(makeDoc({ files: [image('i1', { processing: true })] }))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
      expect(api.getFileList).toHaveBeenCalledTimes(1)
      wrapper.unmount()
      poll.resolve([image('i1', { processing: false })])
      await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3)
      expect(requested()).toEqual(['i1'])
      expect(api.getFileList).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('file area: changes made in the list', () => {
  const files = () => [file('f1', 'a.txt'), file('f2', 'b.txt'), file('f3', 'c.txt')]
  const reverse = (wrapper: Wrapper) =>
    wrapper.getComponent(DataTable).vm.$emit('row-reorder', { value: [...files()].reverse() })
  const refreshed = (invalidate: ReturnType<typeof mountView>['invalidate']) =>
    invalidate.mock.calls.map(([filters]) => filters?.queryKey)

  it('saves a new name and refreshes the document', async () => {
    const { wrapper, invalidate } = mountView(makeDoc({ files: files() }))
    await showMode(wrapper, 'list')
    await chooseFileAction(wrapper.findAll('.file-data-table tbody tr')[1].element, 'rename')
    const input = wrapper.get('input.rename-input')
    await input.setValue('  new.txt ')
    await input.trigger('keyup.enter')
    await flushPromises()
    expect(api.renameFile.mock.calls).toEqual([['f2', 'new.txt']])
    expect(refreshed(invalidate)).toEqual([['document', 'doc-1']])
  })

  it('saves a new order, and takes it back when the server refuses', async () => {
    const save = deferred()
    api.reorderFiles.mockReturnValue(save.promise)
    const { wrapper, invalidate } = mountView(makeDoc({ files: files() }))
    await showMode(wrapper, 'list')
    await reverse(wrapper)
    expect(api.reorderFiles.mock.calls).toEqual([['doc-1', ['f3', 'f2', 'f1']]])
    expect(rowNames(wrapper)).toEqual(['c.txt', 'b.txt', 'a.txt'])
    expect(refreshed(invalidate)).toEqual([])

    save.reject(new Error('500'))
    await flushPromises()
    expect(rowNames(wrapper)).toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect(refreshed(invalidate)).toEqual([['document', 'doc-1']])
  })

  it('allows the next change of the order once the first is saved', async () => {
    const { wrapper } = mountView(makeDoc({ files: files() }))
    await showMode(wrapper, 'list')
    await reverse(wrapper)
    await flushPromises()
    expect(rowNames(wrapper)).toEqual(['c.txt', 'b.txt', 'a.txt'])
    await reverse(wrapper)
    expect(api.reorderFiles).toHaveBeenCalledTimes(2)
  })

  it('finishes the save of the list order without touching the grid that replaced it', async () => {
    const save = deferred()
    api.reorderFiles.mockReturnValue(save.promise)
    const { wrapper, invalidate } = mountView(makeDoc({ files: files() }))
    await showMode(wrapper, 'list')
    await reverse(wrapper)
    await showMode(wrapper, 'grid')
    save.reject(new Error('500'))
    await flushPromises()
    expect(tileNames(wrapper)).toEqual(['a.txt', 'b.txt', 'c.txt'])
    expect(wrapper.findAll('.file-card-drag-handle')).toHaveLength(3)
    expect(refreshed(invalidate)).toEqual([['document', 'doc-1']])
  })
})

describe('file area: uploads', () => {
  const uploadBar = (wrapper: VueWrapper, index = 0) => wrapper.findAllComponents({ name: 'FileUpload' })[index]
  const drop = (wrapper: VueWrapper, names: string[], index = 0) =>
    uploadBar(wrapper, index).vm.$emit('uploader', { files: names.map((name) => new File(['x'], name)) })
  const uploads = () =>
    api.uploadFile.mock.calls.map((call) => [call[0], (call[1] as File).name, call[3]])

  it('keeps sending to the document the files were dropped on after another one is opened', async () => {
    const first = deferred()
    api.uploadFile.mockReturnValueOnce(first.promise)
    const { wrapper, docRef, invalidate } = mountView(
      makeDoc({ id: 'doc-old', files: [file('f-old', 'same.txt')] }),
    )
    await drop(wrapper, ['new.txt', 'same.txt'])
    expect(uploads()).toEqual([['doc-old', 'new.txt', undefined]])
    expect(uploadBar(wrapper).props('disabled')).toBe(true)

    // The query has no data between two documents, so the area is removed and created again.
    docRef.value = undefined
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.upload-stub').exists()).toBe(false)
    docRef.value = makeDoc({ id: 'doc-new', files: [file('f-new', 'same.txt')] })
    await wrapper.vm.$nextTick()

    expect(uploadBar(wrapper).props('disabled'), 'the batch still holds the upload bar').toBe(true)
    await drop(wrapper, ['second-batch.txt'])
    expect(api.uploadFile, 'a second batch is refused').toHaveBeenCalledTimes(1)

    first.resolve({ data: { status: 'ok' } })
    await flushPromises()
    const conflict = wrapper.findComponent(FileConflictDialog)
    expect(conflict.props()).toMatchObject({ visible: true, fileName: 'same.txt' })

    // The question outlives the same gap: the answer has to reach the waiting batch.
    docRef.value = undefined
    await wrapper.vm.$nextTick()
    docRef.value = makeDoc({ id: 'doc-new', files: [file('f-new', 'same.txt')] })
    await wrapper.vm.$nextTick()
    const reopened = wrapper.findComponent(FileConflictDialog)
    expect(reopened.props()).toMatchObject({ visible: true, fileName: 'same.txt' })
    reopened.vm.$emit('decide', { action: 'version', applyToAll: false })
    await flushPromises()

    expect(uploads()).toEqual([
      ['doc-old', 'new.txt', undefined],
      ['doc-old', 'same.txt', 'f-old'],
    ])
    expect(api.clearUploadBar, 'the sent files leave the upload bar after each batch').toHaveBeenCalledTimes(2)
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toContainEqual(['document', 'doc-old'])
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).not.toContainEqual(['document', 'doc-new'])
    expect(uploadBar(wrapper).props('disabled')).toBe(false)
  })

  it('lets an upload in one view replace the refresh another view of the document still runs', async () => {
    vi.useFakeTimers()
    try {
      const getDocument = vi.fn(() => Promise.resolve(makeDoc({ file_count: 1, file_id: null })))
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
      const Host = defineComponent({
        setup() {
          const { data } = useQuery({ queryKey: ['document', 'doc-1'], queryFn: getDocument })
          provide(DocumentKey, data)
          return () => [h(DocumentViewContent), h(DocumentViewContent)]
        },
      })
      const wrapper = mount(Host, {
        global: { ...global, plugins: [PrimeVue, [VueQueryPlugin, { queryClient }]] },
      })
      mounted.push(wrapper)
      await vi.advanceTimersByTimeAsync(0)
      getDocument.mockClear()

      await drop(wrapper, ['a.txt'], 0)
      await flushPromises()
      await drop(wrapper, ['b.txt'], 1)
      await flushPromises()
      expect(getDocument, 'one refresh at once per upload').toHaveBeenCalledTimes(2)

      // The document never gets its served file, so the surviving refresh uses both its retries.
      // Two live ones would use four.
      await vi.advanceTimersByTimeAsync(5000)
      expect(getDocument).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('file area: renaming in the grid', () => {
  async function openEditor(wrapper: Wrapper) {
    await chooseFileAction(wrapper.get('.file-preview-card').element, 'rename')
    const input = wrapper.get<HTMLInputElement>('input.grid-rename-input')
    input.element.focus()
    return input
  }

  it('asks for focus, and keeps it and the typed name through a refresh', async () => {
    const { wrapper, docRef } = mountView(makeDoc({ files: [file('f1', 'a.txt')] }))
    const input = await openEditor(wrapper)
    expect(input.attributes('autofocus')).toBeDefined()
    await input.setValue('typed.txt')
    docRef.value = makeDoc({ files: [file('f1', 'a.txt'), file('f2', 'b.txt')] })
    await wrapper.vm.$nextTick()
    expect(tileNames(wrapper), 'the refresh reached the grid').toEqual(['a.txt', 'b.txt'])

    expect(document.activeElement).toBe(input.element)
    expect(wrapper.get<HTMLInputElement>('input.grid-rename-input').element.value).toBe('typed.txt')
    expect(api.renameFile).not.toHaveBeenCalled()

    input.element.blur()
    await flushPromises()
    expect(api.renameFile.mock.calls).toEqual([['f1', 'typed.txt']])
  })

  it('saves nothing when the field loses focus after Escape', async () => {
    const { wrapper } = mountView(makeDoc({ files: [file('f1', 'a.txt')] }))
    const input = await openEditor(wrapper)
    await input.setValue('typed.txt')

    // Both events in one task: a browser blurs the field while Vue removes it.
    input.element.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape' }))
    input.element.blur()
    await flushPromises()

    expect(wrapper.find('input.grid-rename-input').exists()).toBe(false)
    expect(api.renameFile).not.toHaveBeenCalled()
  })
})

describe('file area: document listeners of a tile drag', () => {
  // Counts what is registered on the document, whoever registered it.
  function watchMouseUpListeners() {
    const active = new Set<unknown>()
    const add = document.addEventListener.bind(document)
    const remove = document.removeEventListener.bind(document)
    const addSpy = vi.spyOn(document, 'addEventListener').mockImplementation((...args: unknown[]) => {
      if (args[0] === 'mouseup') active.add(args[1])
      add(...(args as Parameters<typeof add>))
    })
    const removeSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((...args: unknown[]) => {
      if (args[0] === 'mouseup') active.delete(args[1])
      remove(...(args as Parameters<typeof remove>))
    })
    return {
      active,
      restore: () => {
        addSpy.mockRestore()
        removeSpy.mockRestore()
      },
    }
  }

  let listeners: ReturnType<typeof watchMouseUpListeners>
  beforeEach(() => (listeners = watchMouseUpListeners()))
  afterEach(() => listeners.restore())

  async function pressHandle() {
    const { wrapper } = mountView(makeDoc({ files: [file('f1', 'a.txt'), file('f2', 'b.txt')] }))
    expect(listeners.active.size).toBe(0)
    await wrapper.get('.file-card-drag-handle').trigger('mousedown')
    expect(listeners.active.size).toBe(1)
    return wrapper
  }

  it('leaves none behind when the view is closed with the handle pressed', async () => {
    const wrapper = await pressHandle()
    wrapper.unmount()
    expect(listeners.active.size).toBe(0)
  })

  it('leaves none behind after a completed drag', async () => {
    const wrapper = await pressHandle()
    const cards = wrapper.findAll('.file-preview-card')
    await cards[0].trigger('dragstart')
    await cards[1].trigger('dragover')
    await cards[1].trigger('drop')
    await cards[0].trigger('dragend')
    expect(listeners.active.size).toBe(0)
  })

  it('still releases the handle after the grid was replaced by the list', async () => {
    const wrapper = await pressHandle()
    await showMode(wrapper, 'list')
    document.dispatchEvent(new MouseEvent('mouseup'))
    expect(listeners.active.size).toBe(0)
  })
})
