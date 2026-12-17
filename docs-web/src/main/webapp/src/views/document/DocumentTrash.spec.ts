import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import en from '../../locale/en.json'
import { tagCountKeys } from '../../api/queryKeys'

vi.mock('../../api/document', () => ({
  listTrash: vi.fn(() => Promise.resolve({ data: { documents: [], total: 0 } })),
  restoreDocument: vi.fn(() => Promise.resolve({ data: { status: 'ok' } })),
  permanentDeleteDocument: vi.fn(() => Promise.resolve({ data: { status: 'ok' } })),
  emptyTrash: vi.fn(() => Promise.resolve({ data: { deleted_count: 2 } })),
}))
vi.mock('../../api/app', () => ({
  getAppInfo: vi.fn(() => Promise.resolve({ trash_retention_days: 30 })),
}))

// Every trash action asks first except restore; capturing the question lets a test answer it.
const confirmDangerMock = vi.hoisted(() => ({ lastAccept: null as null | (() => void) }))
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({
    confirmDanger: (opts: { accept: () => void }) => {
      confirmDangerMock.lastAccept = opts.accept
    },
  }),
}))

import DocumentTrash from './DocumentTrash.vue'
import { restoreDocument, permanentDeleteDocument, emptyTrash } from '../../api/document'

type TrashVm = {
  doRestore: (doc: { id: string; title: string }) => void
  confirmPermanentDelete: (doc: { id: string; title: string }) => void
  confirmEmptyTrash: () => void
}

async function mountTrash() {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = mount(DocumentTrash, {
    global: { plugins: [i18n, PrimeVue, ToastService, [VueQueryPlugin, { queryClient }]] },
  })
  await flushPromises()
  return { wrapper, vm: wrapper.vm as unknown as TrashVm, invalidate: vi.spyOn(queryClient, 'invalidateQueries') }
}

// TEEDY-237: the tag counts the tree, subtree and facets show are active-documents-only, and the
// tag management verdict tells "carried by a trashed document" apart from "unused". A restore
// brings a document's tags back into every count; a permanent delete or an emptied trash turns
// a trash-only tag into an unused one. Every cached count must go stale on each.
describe('DocumentTrash — trash actions stale every cached tag count (TEEDY-237)', () => {
  const doc = { id: 'doc-1', title: 'Old invoice' }

  beforeEach(() => {
    confirmDangerMock.lastAccept = null
  })

  it('invalidates tagCountKeys after a restore', async () => {
    const { vm, invalidate } = await mountTrash()
    vm.doRestore(doc)
    await flushPromises()

    expect(vi.mocked(restoreDocument)).toHaveBeenCalledWith('doc-1')
    for (const key of tagCountKeys) expect(invalidate).toHaveBeenCalledWith({ queryKey: key })
  })

  it('invalidates tagCountKeys after a permanent delete', async () => {
    const { vm, invalidate } = await mountTrash()
    vm.confirmPermanentDelete(doc)
    confirmDangerMock.lastAccept!()
    await flushPromises()

    expect(vi.mocked(permanentDeleteDocument)).toHaveBeenCalledWith('doc-1')
    for (const key of tagCountKeys) expect(invalidate).toHaveBeenCalledWith({ queryKey: key })
  })

  it('invalidates tagCountKeys after the trash is emptied', async () => {
    const { vm, invalidate } = await mountTrash()
    vm.confirmEmptyTrash()
    confirmDangerMock.lastAccept!()
    await flushPromises()

    expect(vi.mocked(emptyTrash)).toHaveBeenCalled()
    for (const key of tagCountKeys) expect(invalidate).toHaveBeenCalledWith({ queryKey: key })
  })
})
