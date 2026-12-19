import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import { VueQueryPlugin, QueryClient } from '@tanstack/vue-query'
import Skeleton from 'primevue/skeleton'
import { DocumentKey } from '../views/document/documentKey'

// #32: the version-history load state must render CONTENT-SHAPED skeleton rows, not
// a spinner. We hold the load open (a never-resolving getFileVersions) so
// the dialog stays in its `loading` branch, then assert the row skeletons render.
//
// The API is a dependency, not the unit under test — it is mocked. The unit under
// test is the dialog's loading-state TEMPLATE.

const getFileVersionsMock = vi.fn()
const deleteFileMock = vi.fn()
const uploadFileMock = vi.fn()
vi.mock('../api/file', () => ({
  getFileVersions: (...args: unknown[]) => getFileVersionsMock(...args),
  deleteFileVersion: (...args: unknown[]) => deleteFileMock(...args),
  getFileUrl: (id: string) => `/api/file/${id}/data`,
  // uploadFile is pulled in transitively by the version-upload composable; only the
  // upload/delete overlap cases drive it.
  uploadFile: (...args: unknown[]) => uploadFileMock(...args),
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }))

// The shared confirm seam is a dependency: capturing its options lets a test play the
// user's "accept" without mounting the app-level ConfirmDialog.
const confirmDangerMock = vi.fn()
vi.mock('../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: (opts: unknown) => confirmDangerMock(opts) }),
}))
const toastAddMock = vi.fn()
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAddMock }) }))

import FileVersionsDialog from './FileVersionsDialog.vue'

function mountDialog() {
  return mount(FileVersionsDialog, {
    props: { fileId: 'file-1', visible: true },
    global: {
      // The version-upload composable (footer action) resolves toast, query client
      // and the injected document at setup, so provide all three even though the
      // loading-state branch under test never renders the upload button.
      plugins: [PrimeVue, ToastService, [VueQueryPlugin, { queryClient: new QueryClient() }]],
      provide: { [DocumentKey as symbol]: ref({ id: 'doc-1' }) },
      stubs: {
        // Dialog teleports to <body>; render its default slot inline so the test
        // can query the loading region without chasing the teleport target.
        Dialog: { props: ['visible'], template: '<div class="dlg"><slot /><slot name="footer" /></div>' },
        DataTable: true,
        Column: true,
        Button: true,
        EmptyState: true,
        ErrorState: true,
      },
      directives: { tooltip: {} },
    },
  })
}

describe('FileVersionsDialog — loading state (#32)', () => {
  beforeEach(() => {
    getFileVersionsMock.mockReset()
    // Never resolves: the dialog stays in the `loading` branch.
    getFileVersionsMock.mockReturnValue(new Promise(() => {}))
  })

  it('renders several content-shaped skeleton rows while loading (no spinner)', async () => {
    const wrapper = mountDialog()
    await flushPromises()
    const region = wrapper.find('.versions-loading')
    expect(region.exists()).toBe(true)
    // Row-shaped: MORE THAN ONE skeleton (a placeholder list, not a single blob).
    const skeletons = wrapper.findAllComponents(Skeleton)
    expect(skeletons.length).toBeGreaterThan(1)
    // Accessible status label for the loading region.
    expect(region.attributes('role')).toBe('status')
  })
})

// #344: a writer can delete one version from the history. The rows are rendered by the
// real DataTable so the per-row control is exercised the way a user reaches it.
describe('FileVersionsDialog — delete a version (#344)', () => {
  const VERSIONS = [
    { id: 'file-0', name: 'a.txt', version: 0, mimetype: 'text/plain', create_date: 1 },
    { id: 'file-1', name: 'a.txt', version: 1, mimetype: 'text/plain', create_date: 2 },
  ]
  let queryClient: QueryClient

  function mountRows(props: { fileId: string; writable?: boolean }) {
    return mount(FileVersionsDialog, {
      props: { ...props, visible: true },
      global: {
        plugins: [PrimeVue, ToastService, [VueQueryPlugin, { queryClient }]],
        provide: { [DocumentKey as symbol]: ref({ id: 'doc-1' }) },
        stubs: {
          Dialog: { props: ['visible'], template: '<div class="dlg"><slot /><slot name="footer" /></div>' },
          EmptyState: true,
          ErrorState: true,
        },
        directives: { tooltip: {} },
      },
    })
  }

  const deleteButtons = (w: ReturnType<typeof mountRows>) =>
    w.findAll('button[aria-label="ui.versions.delete"]')

  beforeEach(() => {
    queryClient = new QueryClient()
    getFileVersionsMock.mockReset()
    deleteFileMock.mockReset()
    confirmDangerMock.mockReset()
    toastAddMock.mockReset()
    uploadFileMock.mockReset()
    getFileVersionsMock.mockResolvedValue(VERSIONS)
    deleteFileMock.mockResolvedValue({ data: { status: 'ok' } })
  })

  it('offers a delete control on every row when writable with two or more versions', async () => {
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    expect(deleteButtons(w)).toHaveLength(2)
  })

  it('tells a writer that an older version can be deleted, not that history is read-only', async () => {
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    expect(w.find('.versions-hint').text()).toBe('ui.versions.writable_hint')
  })

  it('keeps the read-only hint for a viewer who cannot write', async () => {
    const w = mountRows({ fileId: 'file-1', writable: false })
    await flushPromises()
    expect(w.find('.versions-hint').text()).toBe('ui.versions.read_only_hint')
  })

  it('offers no delete control to a read-only viewer', async () => {
    const w = mountRows({ fileId: 'file-1', writable: false })
    await flushPromises()
    expect(w.findAll('tbody tr')).toHaveLength(2)
    expect(deleteButtons(w)).toHaveLength(0)
  })

  it('offers no delete control when only one version exists (that is the ordinary file delete)', async () => {
    getFileVersionsMock.mockResolvedValue([VERSIONS[0]])
    const w = mountRows({ fileId: 'file-0', writable: true })
    await flushPromises()
    expect(w.findAll('tbody tr')).toHaveLength(1)
    expect(deleteButtons(w)).toHaveLength(0)
  })

  it('asks first, then deletes that row\'s version and reloads the list', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    // Rows are newest-first, so the second row is v1 (id file-0).
    await deleteButtons(w)[1].trigger('click')
    expect(confirmDangerMock).toHaveBeenCalledTimes(1)
    expect(deleteFileMock).not.toHaveBeenCalled()

    getFileVersionsMock.mockResolvedValue([VERSIONS[1]])
    await confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()

    expect(deleteFileMock).toHaveBeenCalledWith('file-0')
    expect(getFileVersionsMock).toHaveBeenCalledTimes(2)
    expect(getFileVersionsMock).toHaveBeenLastCalledWith('file-1')
    expect(w.findAll('tbody tr')).toHaveLength(1)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['document', 'doc-1'] })
  })

  it('reloads against the promoted version when the dialog\'s own (latest) version is deleted', async () => {
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    await deleteButtons(w)[0].trigger('click')
    getFileVersionsMock.mockResolvedValue([VERSIONS[0]])
    await confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()

    expect(deleteFileMock).toHaveBeenCalledWith('file-1')
    // The deleted id would 404; the surviving chain is read through the promoted version.
    expect(getFileVersionsMock).toHaveBeenLastCalledWith('file-0')
  })

  it('holds every delete control disabled while one delete is in flight', async () => {
    let settle: (v: unknown) => void = () => {}
    deleteFileMock.mockReturnValue(new Promise((r) => { settle = r }))
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    await deleteButtons(w)[1].trigger('click')
    const pending = confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()
    // A second confirm racing the first would delete the promoted version too.
    for (const b of deleteButtons(w)) expect(b.attributes('disabled')).toBeDefined()
    getFileVersionsMock.mockResolvedValue([VERSIONS[1]])
    settle({ data: { status: 'ok' } })
    await pending
    await flushPromises()
    expect(deleteFileMock).toHaveBeenCalledTimes(1)
  })

  function deferDelete() {
    let settle: (v: unknown) => void = () => {}
    deleteFileMock.mockReturnValue(new Promise((r) => { settle = r }))
    return () => settle({ data: { status: 'ok' } })
  }
  const uploadButton = (w: ReturnType<typeof mountRows>) =>
    w.findAll('button').find((b) => b.text() === 'ui.versions.upload_new')!

  it('leaves another file\'s history alone when a pending delete completes after a switch', async () => {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const resolveDelete = deferDelete()
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    // Delete the latest of chain A, whose survivor would be file-0.
    await deleteButtons(w)[0].trigger('click')
    const pending = confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()

    const OTHER = [{ id: 'other-0', name: 'b.pdf', version: 0, mimetype: 'application/pdf', create_date: 3 }]
    getFileVersionsMock.mockResolvedValue(OTHER)
    await w.setProps({ fileId: 'other-0' })
    await flushPromises()
    resolveDelete()
    await pending
    await flushPromises()

    expect(getFileVersionsMock).not.toHaveBeenCalledWith('file-0')
    expect(getFileVersionsMock).toHaveBeenLastCalledWith('other-0')
    expect(w.findAll('tbody tr')).toHaveLength(1)
    expect(w.find('tbody').text()).toContain('application/pdf')
    // The originating document's file list still has to learn about the delete.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['document', 'doc-1'] })
  })

  it('still reloads the survivor when the same file is reopened by another version id while a delete is pending', async () => {
    const pick = async (w: ReturnType<typeof mountRows>) => {
      const input = w.find('input.upload-version-input')
      Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['x'], 'a.txt', { type: 'text/plain' })] })
      await input.trigger('change')
      await flushPromises()
    }
    // Opened on v1 alone; uploading v2 from the dialog reloads through v1's id.
    getFileVersionsMock.mockResolvedValue([VERSIONS[0]])
    uploadFileMock.mockResolvedValue({ data: { id: 'file-1' } })
    const w = mountRows({ fileId: 'file-0', writable: true })
    await flushPromises()
    getFileVersionsMock.mockResolvedValue(VERSIONS)
    await pick(w)
    expect(w.findAll('tbody tr')).toHaveLength(2)

    // Delete v2 (the head), and while the DELETE is pending close and reopen the same file —
    // the document's file list now names it by v2's id.
    const resolveDelete = deferDelete()
    await deleteButtons(w)[0].trigger('click')
    const pending = confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()
    await w.setProps({ visible: false })
    await w.setProps({ fileId: 'file-1', visible: true })
    await flushPromises()
    expect(getFileVersionsMock).toHaveBeenLastCalledWith('file-1')

    getFileVersionsMock.mockResolvedValue([VERSIONS[0]])
    resolveDelete()
    await pending
    await flushPromises()

    expect(getFileVersionsMock).toHaveBeenLastCalledWith('file-0')
    expect(w.findAll('tbody tr')).toHaveLength(1)
    // The next upload chains onto the surviving v1, not the deleted v2.
    uploadFileMock.mockClear()
    getFileVersionsMock.mockClear()
    await pick(w)
    expect(uploadFileMock).toHaveBeenCalledWith('doc-1', expect.any(File), undefined, 'file-0')
    // Cleared above so this proves the post-upload reload itself reads through a live id.
    expect(getFileVersionsMock).toHaveBeenCalledTimes(1)
    expect(getFileVersionsMock).toHaveBeenLastCalledWith('file-0')
  })

  it('does not reload into a closed dialog when a pending delete completes', async () => {
    const resolveDelete = deferDelete()
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    await deleteButtons(w)[0].trigger('click')
    const pending = confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()
    await w.setProps({ visible: false })
    resolveDelete()
    await pending
    await flushPromises()
    expect(getFileVersionsMock).toHaveBeenCalledTimes(1)
  })

  it('holds "Upload new version" disabled while a delete and its reload are in flight', async () => {
    const resolveDelete = deferDelete()
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    expect(uploadButton(w).attributes('disabled')).toBeUndefined()
    await deleteButtons(w)[1].trigger('click')
    const pending = confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()
    // An upload based on the old chain head would race the server's promotion.
    expect(uploadButton(w).attributes('disabled')).toBeDefined()
    let finishReload: (v: unknown) => void = () => {}
    getFileVersionsMock.mockReturnValue(new Promise((r) => { finishReload = r }))
    resolveDelete()
    await flushPromises()
    // During the reload the footer action is either hidden (loading) or disabled — never usable.
    const during = w.findAll('button').find((b) => b.text() === 'ui.versions.upload_new')
    expect(during === undefined || during.attributes('disabled') !== undefined).toBe(true)
    finishReload([VERSIONS[1]])
    await pending
    await flushPromises()
    expect(uploadButton(w).attributes('disabled')).toBeUndefined()
  })

  it('holds every delete control disabled while a version upload is in flight', async () => {
    let finishUpload: (v: unknown) => void = () => {}
    uploadFileMock.mockReturnValue(new Promise((r) => { finishUpload = r }))
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    for (const b of deleteButtons(w)) expect(b.attributes('disabled')).toBeUndefined()
    const input = w.find('input.upload-version-input')
    Object.defineProperty(input.element, 'files', { value: [new File(['x'], 'a.txt', { type: 'text/plain' })] })
    await input.trigger('change')
    await flushPromises()
    expect(uploadFileMock).toHaveBeenCalledTimes(1)
    // Deleting the version the upload is chained onto would strand the new version.
    for (const b of deleteButtons(w)) expect(b.attributes('disabled')).toBeDefined()
    finishUpload({ data: { id: 'file-2' } })
    await flushPromises()
    for (const b of deleteButtons(w)) expect(b.attributes('disabled')).toBeUndefined()
  })

  it('shows the server\'s reason when the delete is refused and keeps the list', async () => {
    deleteFileMock.mockRejectedValue({ response: { status: 403, data: { type: 'ForbiddenError', message: 'You do not have access to this file' } } })
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    await deleteButtons(w)[1].trigger('click')
    await confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()

    expect(toastAddMock).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', summary: 'ui.versions.delete_failed', detail: 'You do not have access to this file' }),
    )
    expect(getFileVersionsMock).toHaveBeenCalledTimes(1)
    expect(w.findAll('tbody tr')).toHaveLength(2)
  })

  it('explains a last-version refusal and reloads the list through the version that is still live', async () => {
    deleteFileMock.mockRejectedValue({ response: { status: 400, data: { type: 'LastVersion', message: 'server wording' } } })
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    // Another editor has deleted file-1 since the list was read, so only file-0 can be read.
    getFileVersionsMock.mockImplementation((id: string) =>
      id === 'file-0' ? Promise.resolve([VERSIONS[0]]) : Promise.reject(new Error('404')),
    )
    await deleteButtons(w)[1].trigger('click')
    await confirmDangerMock.mock.calls[0][0].accept()
    await flushPromises()

    expect(deleteFileMock).toHaveBeenCalledWith('file-0')
    expect(toastAddMock).toHaveBeenCalledTimes(1)
    expect(toastAddMock).toHaveBeenCalledWith(
      expect.objectContaining({ severity: 'error', summary: 'ui.versions.delete_failed', detail: 'ui.versions.delete_last_refused' }),
    )
    expect(getFileVersionsMock).toHaveBeenLastCalledWith('file-0')
    expect(w.findAll('tbody tr')).toHaveLength(1)
    expect(deleteButtons(w)).toHaveLength(0)
    // The document behind the dialog may still serve the version the other editor deleted.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['document', 'doc-1'] })
  })

  it('does not reload into a closed dialog when a last-version refusal arrives', async () => {
    let refuse!: (e: unknown) => void
    deleteFileMock.mockReturnValue(new Promise((_, reject) => { refuse = reject }))
    const w = mountRows({ fileId: 'file-1', writable: true })
    await flushPromises()
    await deleteButtons(w)[1].trigger('click')
    const pending = confirmDangerMock.mock.calls[0][0].accept()
    await w.setProps({ visible: false })
    refuse({ response: { status: 400, data: { type: 'LastVersion' } } })
    await pending
    await flushPromises()

    expect(getFileVersionsMock).toHaveBeenCalledTimes(1)
  })
})
