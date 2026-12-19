import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import PrimeVue from 'primevue/config'
import ConfirmationService from 'primevue/confirmationservice'
import ToastService from 'primevue/toastservice'
import type { DocumentDetail } from '../../api/document'
import { DocumentKey } from './documentKey'

// The view derives its per-user file-view-mode key from the auth store, so every mount
// needs an active pinia (no user → anonymous username → grid default, where the rotation
// preview cards live).
beforeEach(() => setActivePinia(createPinia()))

// v3.5.2 — PERSISTED, non-destructive IMAGE rotation, per file card. The API modules are
// DEPENDENCIES (mocked); the unit under test is DocumentViewContent's image preview rotation
// behavior: each card persists its own file's rotation via setRotation, computed as the ABSOLUTE
// next value from the persisted rotation (never compounding), and the served _web raster is
// physically rotated server-side so NO CSS transform is applied on the persisted path.

const setRotationMock = vi.fn(() => Promise.resolve({ data: { status: 'ok' } }))
const invalidateMock = vi.fn()
// DocumentViewContent syncs the preview to a `?file=` deep link (#192), so it now resolves
// a route and a router. A static stand-in is enough here — this spec drives neither.
vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'document-view-content', params: { id: 'doc-1' }, query: {} }),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('../../api/file', () => ({
  buildFileLink: (d: string, fid: string) => `https://app/#/document/view/${d}/content?file=${fid}`,
  getFileUrl: (id: string, size?: string, _shareId?: string, rotation?: number) => {
    const params = new URLSearchParams()
    if (size) params.set('size', size)
    if ((size === 'web' || size === 'thumb') && rotation) params.set('v', String(rotation))
    const suffix = params.toString()
    return `/api/file/${id}/data${suffix ? `?${suffix}` : ''}`
  },
  setRotation: (...a: unknown[]) => setRotationMock(...a),
  deleteFile: vi.fn(),
  renameFile: vi.fn(),
  uploadFile: vi.fn(),
}))
vi.mock('vue-i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-i18n')>()),
  useI18n: () => ({ t: (k: string) => k }),
}))
// PdfViewer pulls in the real pdf.js (needs DOMMatrix/canvas, absent in jsdom).
vi.mock('../../components/PdfViewer.vue', () => ({
  default: { name: 'PdfViewer', render: () => null },
}))
vi.mock('@tanstack/vue-query', () => ({
  // getQueryData is part of the client surface the view uses: after an upload it reads the
  // refetched document back to decide whether the served-file pointer still needs settling
  // (#199). A mock without it rejects out of a detached promise instead of failing a test.
  useQueryClient: () => ({ invalidateQueries: invalidateMock, getQueryData: () => undefined, cancelQueries: () => Promise.resolve() }),
}))
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: vi.fn() }),
}))

vi.stubGlobal('URL', {
  ...URL,
  createObjectURL: (blob: Blob) => {
    const tag = (blob as unknown as { _tag?: string })?._tag ?? 'blob:test'
    return tag
  },
  revokeObjectURL: () => {},
})
vi.mock('../../composables/usePreviewQueue', () => ({
  usePreviewQueue: () => ({
    enqueue: (fileId: string, size?: string, _p?: number, _s?: string, rotation?: number) => {
      const params = new URLSearchParams()
      if (size) params.set('size', size)
      if ((size === 'web' || size === 'thumb') && rotation) params.set('v', String(rotation))
      const suffix = params.toString()
      const url = `/api/file/${fileId}/data${suffix ? `?${suffix}` : ''}`
      const blob = new Blob(['x'])
      ;(blob as unknown as { _tag: string })._tag = url
      return Promise.resolve(blob)
    },
    cancel: () => {},
    reprioritize: () => {},
  }),
}))

import DocumentViewContent from './DocumentViewContent.vue'

function makeDoc(id: string, rotations: [number?, number?] = [undefined, undefined]): DocumentDetail {
  return {
    id,
    title: 'Doc',
    writable: true,
    files: [
      { id: 'img-a', name: 'a.png', mimetype: 'image/png', size: 10, rotation: rotations[0] },
      { id: 'img-b', name: 'b.png', mimetype: 'image/png', size: 20, rotation: rotations[1] },
    ],
  } as unknown as DocumentDetail
}

function mountContent(docRef: ReturnType<typeof ref<DocumentDetail | undefined>>) {
  return mount(DocumentViewContent, {
    global: {
      plugins: [PrimeVue, ConfirmationService, ToastService],
      provide: { [DocumentKey as symbol]: docRef },
      stubs: {
        PdfViewer: true,
        EmptyState: true,
        FileVersionsDialog: true,
        FileUpload: true,
        CameraCaptureButton: true,
        UploadProgressList: true,
        InputText: true,
        // No @click emit: the parent's `@click` handler falls through natively.
        Button: {
          props: ['icon', 'ariaLabel', 'disabled'],
          template: '<button :aria-label="ariaLabel" :disabled="disabled"></button>',
        },
      },
      directives: { tooltip: {} },
    },
  })
}

describe('DocumentViewContent persisted image rotation', () => {
  beforeEach(() => {
    setRotationMock.mockClear().mockResolvedValue({ data: { status: 'ok' } })
    invalidateMock.mockClear()
  })

  it('persists rotation per card without cross-talk between siblings', async () => {
    const docRef = ref<DocumentDetail | undefined>(makeDoc('doc-1'))
    const wrapper = mountContent(docRef)
    await flushPromises()

    const cards = wrapper.findAll('.file-preview-card')
    expect(cards.length).toBe(2)

    // Rotate the FIRST card right (from 0 → 90). Only img-a is persisted.
    await cards[0].get('[aria-label="ui.rotate_right"]').trigger('click')
    await flushPromises()
    expect(setRotationMock).toHaveBeenCalledTimes(1)
    expect(setRotationMock).toHaveBeenLastCalledWith('img-a', 90)

    // Rotate the SECOND card left (from 0 → 270). Only img-b is persisted.
    await cards[1].get('[aria-label="ui.rotate_left"]').trigger('click')
    await flushPromises()
    expect(setRotationMock).toHaveBeenLastCalledWith('img-b', 270)
  })

  it('computes the next value as the ABSOLUTE rotation from the persisted value (no compounding)', async () => {
    // The card's persisted rotation is 180; a rotate-right must send 270, not accumulate from 0.
    const docRef = ref<DocumentDetail | undefined>(makeDoc('doc-1', [180, undefined]))
    const wrapper = mountContent(docRef)
    await flushPromises()

    const card = wrapper.findAll('.file-preview-card')[0]
    await card.get('[aria-label="ui.rotate_right"]').trigger('click')
    await flushPromises()
    expect(setRotationMock).toHaveBeenLastCalledWith('img-a', 270)
  })

  it('does NOT apply a CSS rotate transform on the persisted path (server bakes the raster)', async () => {
    const docRef = ref<DocumentDetail | undefined>(makeDoc('doc-1', [90, undefined]))
    const wrapper = mountContent(docRef)
    await flushPromises()

    const img = wrapper.findAll('.rotatable-image')[0]
    expect(img.attributes('style') ?? '').not.toContain('rotate')
    // The rotation is carried by the URL cache-bust key instead.
    expect(img.attributes('src')).toBe('/api/file/img-a/data?size=web&v=90')
  })

  it('invalidates the document AND the documents list after persisting a rotation', async () => {
    const docRef = ref<DocumentDetail | undefined>(makeDoc('doc-1'))
    const wrapper = mountContent(docRef)
    await flushPromises()

    await wrapper.findAll('.file-preview-card')[0].get('[aria-label="ui.rotate_right"]').trigger('click')
    await flushPromises()
    const keys = invalidateMock.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey)
    expect(keys).toContainEqual(['document', 'doc-1'])
    // Every list consumer (gallery/table/slide-over) must refetch to pick up the new file_rotation.
    expect(keys).toContainEqual(['documents'])
  })

  it('renders each card at its persisted rotation cache-bust when the document changes', async () => {
    const docRef = ref<DocumentDetail | undefined>(makeDoc('doc-1', [90, undefined]))
    const wrapper = mountContent(docRef)
    await flushPromises()
    expect(wrapper.findAll('.rotatable-image')[0].attributes('src')).toBe(
      '/api/file/img-a/data?size=web&v=90',
    )

    // Switch to a different document whose main file is upright — the served URL follows the new
    // persisted value (no leftover cache-bust from the previous document).
    docRef.value = makeDoc('doc-2', [0, undefined])
    await flushPromises()
    expect(wrapper.findAll('.rotatable-image')[0].attributes('src')).toBe('/api/file/img-a/data?size=web')
  })

  const rotateButtons = (card: { findAll: (s: string) => { attributes: (n: string) => string | undefined }[] }) =>
    card.findAll('.image-preview-controls button').map((button) => button.attributes('disabled') !== undefined)

  it('shows the new rotation at once and blocks only that card until the refresh is done', async () => {
    let saved!: (value: { data: { status: string } }) => void
    setRotationMock.mockReturnValue(new Promise((resolve) => (saved = resolve)))
    let refreshed!: () => void
    invalidateMock.mockReturnValue(new Promise<void>((resolve) => (refreshed = resolve)))
    const docRef = ref<DocumentDetail | undefined>(makeDoc('doc-1'))
    const wrapper = mountContent(docRef)
    await flushPromises()
    const cards = () => wrapper.findAll('.file-preview-card')

    await cards()[0].get('[aria-label="ui.rotate_right"]').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.rotatable-image').map((image) => image.attributes('src'))).toEqual([
      '/api/file/img-a/data?size=web&v=90',
      '/api/file/img-b/data?size=web',
    ])
    expect(cards().map(rotateButtons)).toEqual([[true, true], [false, false]])

    saved({ data: { status: 'ok' } })
    await flushPromises()
    expect(cards().map(rotateButtons), 'the saved value has not arrived yet').toEqual([[true, true], [false, false]])

    docRef.value = makeDoc('doc-1', [90, undefined])
    refreshed()
    await flushPromises()
    expect(cards().map(rotateButtons)).toEqual([[false, false], [false, false]])
    expect(wrapper.findAll('.rotatable-image')[0].attributes('src')).toBe('/api/file/img-a/data?size=web&v=90')
    invalidateMock.mockReset()
  })

  it('goes back to the saved rotation when the server refuses', async () => {
    let fail!: (reason: unknown) => void
    setRotationMock.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
    const wrapper = mountContent(ref<DocumentDetail | undefined>(makeDoc('doc-1', [180, undefined])))
    await flushPromises()
    const card = () => wrapper.findAll('.file-preview-card')[0]

    await card().get('[aria-label="ui.rotate_right"]').trigger('click')
    await flushPromises()
    expect(card().get('.rotatable-image').attributes('src')).toBe('/api/file/img-a/data?size=web&v=270')

    fail(new Error('500'))
    await flushPromises()
    expect(card().get('.rotatable-image').attributes('src')).toBe('/api/file/img-a/data?size=web&v=180')
    expect(rotateButtons(card())).toEqual([false, false])
    expect(invalidateMock).not.toHaveBeenCalled()
  })

  it('saves the rotation a PDF viewer reports, as a value between 0 and 270', async () => {
    const pdf = { id: 'pdf-1', name: 'a.pdf', mimetype: 'application/pdf', size: 10, rotation: 90 }
    const doc = { ...makeDoc('doc-1'), files: [pdf] } as unknown as DocumentDetail
    const wrapper = mountContent(ref<DocumentDetail | undefined>(doc))
    await flushPromises()
    const viewer = wrapper.getComponent({ name: 'PdfViewer' })
    viewer.vm.$emit('rotate', 180)
    viewer.vm.$emit('rotate', 360)
    viewer.vm.$emit('rotate', -90)
    await flushPromises()
    expect(setRotationMock.mock.calls).toEqual([['pdf-1', 180], ['pdf-1', 0], ['pdf-1', 270]])
  })
})
