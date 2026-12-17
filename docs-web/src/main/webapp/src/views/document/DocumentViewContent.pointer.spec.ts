import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { defineComponent, h, provide, ref } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import PrimeVue from 'primevue/config'
import { QueryClient, QueryObserver, VueQueryPlugin, useQuery } from '@tanstack/vue-query'
import type { DocumentDetail } from '../../api/document'
import { DocumentKey } from './documentKey'

// #199 — the served-file pointer race. `file_id` is written by DocumentUpdatedAsyncListener
// AFTER PUT /file returns, so the single invalidation the upload used to fire could refetch a
// document that still carries `file_id: null` and cache that null as fresh for staleTime. The
// unit under test is the bounded re-invalidation in DocumentViewContent (settleServingPointer).
//
// The race is made DETERMINISTIC by the document endpoint's stub, not by timing: the response
// the FIRST post-upload refetch sees carries `file_id: null`, the next one carries the pointer.
// Against a one-shot invalidation the cached pointer therefore stays null forever, which is the
// red-first signal; the stub never depends on a real listener or a real clock.

beforeEach(() => setActivePinia(createPinia()))

vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: vi.fn() }) }))
const uploadFileMock = vi.hoisted(() => vi.fn())
const deleteFileMock = vi.hoisted(() => vi.fn())
const confirmDangerMock = vi.hoisted(() => vi.fn())
// DocumentViewContent syncs the preview to a `?file=` deep link (#192), so it now resolves
// a route and a router. A static stand-in is enough here — this spec drives neither.
vi.mock('vue-router', () => ({
  useRoute: () => ({ name: 'document-view-content', params: { id: 'doc-1' }, query: {} }),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('../../api/file', () => ({
  buildFileLink: (d: string, fid: string) => `https://app/#/document/view/${d}/content?file=${fid}`,
  getFileUrl: (id: string) => `/api/file/${id}/data`,
  setRotation: vi.fn(),
  deleteFile: (...a: unknown[]) => deleteFileMock(...a),
  renameFile: vi.fn(),
  uploadFile: (...a: unknown[]) => uploadFileMock(...a),
}))
vi.mock('vue-i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('vue-i18n')>()),
  useI18n: () => ({ t: (k: string) => k }),
}))
vi.mock('../../components/PdfViewer.vue', () => ({
  default: { name: 'PdfViewer', render: () => null },
}))
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: confirmDangerMock }),
}))
vi.mock('../../composables/usePreviewQueue', () => ({
  usePreviewQueue: () => ({
    enqueue: () => Promise.resolve(null),
    cancel: () => {},
    reprioritize: () => {},
  }),
}))

import DocumentViewContent from './DocumentViewContent.vue'

const DOC_ID = 'doc-ptr'

function makeDoc(overrides: Partial<DocumentDetail>): DocumentDetail {
  return {
    id: DOC_ID,
    title: 'Pointer Doc',
    writable: true,
    file_id: null,
    file_count: 0,
    files: [],
    relations: [],
    tags: [],
    metadata: [],
    ...overrides,
  } as unknown as DocumentDetail
}

/**
 * Mounts the view exactly as production wires it: the injected document IS the
 * ['document', id] query's data, so an invalidation really refetches and really updates
 * the cache the fix reads back. `getDocument` is the only stubbed boundary.
 */
function mountView(responses: DocumentDetail[]) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  })
  const getDocument = vi.fn(() => {
    // The last response repeats once the scripted sequence is exhausted.
    const next = responses.length > 1 ? responses.shift()! : responses[0]
    return Promise.resolve(next)
  })
  // The QUERY OWNER is the host (production: DocumentView owns it, the tab child renders
  // inside). `childMounted` unmounts only the child — exactly what a tab switch does —
  // which leaves the query ACTIVE, so an invalidation from a leaked settle would still
  // refetch. Unmounting the whole tree instead would make the query inactive and
  // `refetchType: 'active'` alone would suppress the refetch, hiding the bug under test.
  const childMounted = ref(true)
  const Host = defineComponent({
    name: 'PointerHost',
    setup() {
      const { data } = useQuery({
        queryKey: ['document', DOC_ID],
        queryFn: getDocument,
      })
      provide(DocumentKey, data)
      return () => (childMounted.value ? h(DocumentViewContent) : h('div', { class: 'child-gone' }))
    },
  })
  const wrapper = mount(Host, {
    global: {
      plugins: [PrimeVue, [VueQueryPlugin, { queryClient }]],
      stubs: {
        PdfViewer: true,
        EmptyState: true,
        FileVersionsDialog: true,
        CameraCaptureButton: true,
        UploadProgressList: true,
        FileUpload: { name: 'FileUpload', template: '<div />', methods: { clear() {} } },
        RouterLink: { template: '<a><slot /></a>' },
      },
      directives: { tooltip: {} },
    },
  })
  return { wrapper, queryClient, getDocument, childMounted }
}

async function triggerUpload(wrapper: ReturnType<typeof mountView>['wrapper']) {
  const file = new File(['bytes'], 'scan.png', { type: 'image/png' })
  await wrapper.findComponent({ name: 'FileUpload' }).vm.$emit('uploader', { files: [file] })
  await flushPromises()
}

/** Run every pending timer-and-promise chain the bounded retry may be waiting on. */
async function settle() {
  await vi.advanceTimersByTimeAsync(3000)
  await flushPromises()
}

/**
 * Advance exactly one retry interval. The next delay is armed only AFTER the refetch this
 * step triggers resolves (at ~500 ms of virtual time), so it falls outside this window —
 * one call to `step()` therefore releases exactly one retry, which is what makes "one
 * refetch per step" an assertable property rather than a race.
 */
async function step() {
  await vi.advanceTimersByTimeAsync(600)
  await flushPromises()
}

describe('DocumentViewContent — post-upload served-pointer reconciliation (#199)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    uploadFileMock.mockReset().mockResolvedValue({ data: { status: 'ok', id: 'file-1', size: 5 } })
  })
  afterEach(() => vi.useRealTimers())

  it('re-invalidates until the served pointer appears when the first refetch still has none', async () => {
    // 1: cold load (no files yet) · 2: post-upload refetch, listener has NOT written the
    // pointer · 3: the listener has caught up.
    const { wrapper, queryClient, getDocument } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    await settle()
    expect(getDocument).toHaveBeenCalledTimes(1)

    await triggerUpload(wrapper)
    await settle()

    // A one-shot invalidation stops at the null-pointer response and caches it as fresh.
    const cached = queryClient.getQueryData<DocumentDetail>(['document', DOC_ID])
    expect(cached?.file_id, 'served pointer reconciled after the upload').toBe('file-1')
    expect(getDocument).toHaveBeenCalledTimes(3)
  })

  it('stops at the first refetch when the pointer is already there (no extra requests)', async () => {
    const { wrapper, queryClient, getDocument } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    await settle()

    await triggerUpload(wrapper)
    await settle()

    expect(queryClient.getQueryData<DocumentDetail>(['document', DOC_ID])?.file_id).toBe('file-1')
    expect(getDocument).toHaveBeenCalledTimes(2)
  })

  it('does NOT loop when the upload failed outright (no files → a null pointer is the truth)', async () => {
    uploadFileMock.mockReset().mockRejectedValue({ response: { status: 500 } })
    const { wrapper, getDocument } = mountView([makeDoc({ file_count: 0, file_id: null })])
    await settle()

    await triggerUpload(wrapper)
    await settle()

    // Exactly one refetch: the unconditional post-batch invalidation, and no retry on top.
    expect(getDocument).toHaveBeenCalledTimes(2)
  })

  it('gives up after a bounded number of attempts rather than polling forever', async () => {
    const { wrapper, getDocument } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: null }),
    ])
    await settle()

    await triggerUpload(wrapper)
    await settle()
    await settle()

    // 1 cold load + 3 bounded attempts, then it stops even though the pointer never lands.
    expect(getDocument).toHaveBeenCalledTimes(4)
  })

  // A second batch is reachable while a settle is still retrying: `runUploads` fires once
  // per batch (the conflict path adds a second) and a fresh drop is accepted as soon as
  // `busy` clears. Two live settlers would invalidate the same exact key concurrently and
  // cancel each other's refetch, so the newer schedule must REPLACE the older one.
  it('a second upload replaces the in-flight settle instead of running two in parallel', async () => {
    const { wrapper, getDocument } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: null }),
    ])
    await settle()
    expect(getDocument).toHaveBeenCalledTimes(1)

    // Two waves back to back, neither given time to retry: each does its first
    // invalidation immediately, and the second supersedes the first.
    await triggerUpload(wrapper)
    await triggerUpload(wrapper)
    expect(getDocument, 'one immediate invalidation per upload wave').toHaveBeenCalledTimes(3)

    // From here only ONE settle may still be alive, so each interval releases exactly one
    // refetch. Two parallel settlers would double every step.
    await step()
    expect(getDocument, 'retry 2 of the surviving wave only').toHaveBeenCalledTimes(4)
    await step()
    expect(getDocument, 'retry 3 of the surviving wave only').toHaveBeenCalledTimes(5)

    // ...and then nothing: the superseded wave has no remaining steps of its own.
    await settle()
    expect(getDocument).toHaveBeenCalledTimes(5)
  })

  // Unmounting only the CHILD (a tab switch) leaves the query active. Since #343 the settle
  // deliberately outlives the view, so it must still stop at its own bound — never poll on.
  it('unmounting mid-retry leaves the settle running only to its bound', async () => {
    const { wrapper, getDocument, childMounted } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: null }),
    ])
    await settle()

    await triggerUpload(wrapper)
    expect(getDocument).toHaveBeenCalledTimes(2)

    childMounted.value = false
    await flushPromises()
    expect(wrapper.find('.child-gone').exists(), 'the child really unmounted').toBe(true)

    await settle()
    expect(getDocument, '1 cold load + the 3 bounded attempts').toHaveBeenCalledTimes(4)
    await settle()
    await settle()
    expect(getDocument, 'nothing after the bound').toHaveBeenCalledTimes(4)
  })
})

describe('DocumentViewContent — the document list follows file changes (#343)', () => {
  const LIST_KEY = ['documents', { offset: 0 }]

  beforeEach(() => {
    vi.useFakeTimers()
    uploadFileMock.mockReset().mockResolvedValue({ data: { status: 'ok', id: 'file-1', size: 5 } })
    deleteFileMock.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    confirmDangerMock.mockReset()
  })
  afterEach(() => vi.useRealTimers())

  // A real observer on the list key: every invalidation of the list becomes a counted refetch,
  // so "how many times was the list refreshed" is read off the effect, not off a spy.
  function observeList(queryClient: QueryClient) {
    const listFetch = vi.fn(() => Promise.resolve({ total: 1, documents: [] }))
    const observer = new QueryObserver(queryClient, { queryKey: LIST_KEY, queryFn: listFetch, staleTime: 30_000 })
    const unsubscribe = observer.subscribe(() => {})
    return { listFetch, unsubscribe }
  }

  it('a multi-file upload refreshes the list after the whole batch — not per file', async () => {
    const { wrapper, queryClient } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 3, file_id: 'file-1' }),
    ])
    const { listFetch, unsubscribe } = observeList(queryClient)
    await settle()
    expect(listFetch, 'the list loaded once before the upload').toHaveBeenCalledTimes(1)

    // What the list had fetched by the time each file of the batch was sent.
    const listFetchesAtEachUpload: number[] = []
    uploadFileMock.mockImplementation(() => {
      listFetchesAtEachUpload.push(listFetch.mock.calls.length)
      return Promise.resolve({ data: { status: 'ok', id: 'file-x', size: 5 } })
    })
    const files = ['a.png', 'b.png', 'c.png'].map((n) => new File(['bytes'], n, { type: 'image/png' }))
    await wrapper.findComponent({ name: 'FileUpload' }).vm.$emit('uploader', { files })
    await settle()

    expect(listFetchesAtEachUpload, 'no list refresh between the files of one batch').toEqual([1, 1, 1])
    // One when the batch ends, one when the pointer settle ends — independent of the file count.
    expect(listFetch, 'two list refreshes for the batch, not one per file').toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('a list nobody is showing is marked stale, so returning to it refetches', async () => {
    const { wrapper, queryClient } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    // The production shape: the list route is unmounted while the document view uploads, so its
    // cached page has no observer — only its invalidated flag decides whether a return refetches.
    queryClient.setQueryData(LIST_KEY, { total: 1, documents: [{ id: DOC_ID, file_id: null }] })
    await settle()
    expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated).toBe(false)

    await triggerUpload(wrapper)
    await settle()

    expect(queryClient.getQueryState(LIST_KEY)?.isInvalidated, 'the cached list is stale after the upload').toBe(true)
  })

  it('a batch that fails part-way still refreshes the list (the files before the failure did land)', async () => {
    const { wrapper, queryClient } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    const { listFetch, unsubscribe } = observeList(queryClient)
    await settle()
    uploadFileMock
      .mockReset()
      .mockResolvedValueOnce({ data: { status: 'ok', id: 'file-1', size: 5 } })
      .mockRejectedValueOnce({ response: { status: 500 } })
    const files = ['a.png', 'b.png'].map((n) => new File(['bytes'], n, { type: 'image/png' }))
    await wrapper.findComponent({ name: 'FileUpload' }).vm.$emit('uploader', { files })
    await settle()

    expect(uploadFileMock).toHaveBeenCalledTimes(2)
    expect(listFetch, 'the list refreshed despite the failed second file').toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('two batches back to back refresh the list per batch, never per file, and the pointer settle is untouched', async () => {
    const { wrapper, queryClient, getDocument } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    const { listFetch, unsubscribe } = observeList(queryClient)
    await settle()

    await triggerUpload(wrapper)
    await triggerUpload(wrapper)
    await settle()

    // Each batch: its batch-end refresh plus its own settle's final one (the pointer is there at
    // once, so each settle ends before the next batch starts) — 1 initial + 2 × 2.
    expect(listFetch, 'two list refreshes per batch').toHaveBeenCalledTimes(5)
    // 1 cold load + one immediate settle invalidation per wave; the pointer is present, so no retry.
    expect(getDocument, 'the list refresh does not touch the document key').toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('the list is refreshed again once the settle sees the served file land', async () => {
    // 1: cold load · 2: first post-upload refetch, pointer not written yet · 3: it landed.
    const { wrapper, queryClient } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    const { listFetch, unsubscribe } = observeList(queryClient)
    await settle()

    await triggerUpload(wrapper)
    // The batch-end refresh can load the row before the server records its file — the #343
    // race — so the list must not be left there.
    expect(listFetch, 'batch-end refresh only, the pointer is not there yet').toHaveBeenCalledTimes(2)

    await step()
    expect(listFetch, 'refreshed when the settle saw the pointer').toHaveBeenCalledTimes(3)
    await settle()
    expect(listFetch, 'and not again').toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('leaving the document mid-settle still gets the list refreshed once the pointer lands', async () => {
    const { wrapper, queryClient, getDocument } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    const { listFetch, unsubscribe } = observeList(queryClient)
    await settle()

    await triggerUpload(wrapper)
    expect(getDocument).toHaveBeenCalledTimes(2)
    // Going back to the list unmounts the WHOLE document view, query owner included: nothing
    // observes the document query any more.
    wrapper.unmount()
    await flushPromises()

    await step()
    expect(getDocument, 'the settle still asked the server after the view was gone').toHaveBeenCalledTimes(3)
    expect(listFetch, 'the list was refreshed when the pointer landed').toHaveBeenCalledTimes(3)
    await settle()
    expect(getDocument).toHaveBeenCalledTimes(3)
    expect(listFetch).toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('when the pointer never lands the settle stops at its bound and still refreshes the list once', async () => {
    const { wrapper, queryClient, getDocument } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: null }),
    ])
    const { listFetch, unsubscribe } = observeList(queryClient)
    await settle()

    await triggerUpload(wrapper)
    await settle()
    expect(getDocument, '1 cold load + 3 bounded attempts').toHaveBeenCalledTimes(4)
    expect(listFetch, 'initial + batch end + settle end').toHaveBeenCalledTimes(3)

    await settle()
    await settle()
    expect(getDocument, 'no attempt past the bound').toHaveBeenCalledTimes(4)
    expect(listFetch, 'no refresh past the bound').toHaveBeenCalledTimes(3)
    unsubscribe()
  })

  it('a list request still in flight when the settle ends is replaced, not trusted', async () => {
    // The list's FIRST load (nothing cached yet) started before the server recorded the file and
    // is still pending when the settle ends. TanStack would fold a plain invalidation into that
    // pending request, whose file-less answer would then count as fresh for the staleTime.
    const { wrapper, queryClient } = mountView([
      makeDoc({ file_count: 0, file_id: null }),
      makeDoc({ file_count: 1, file_id: 'file-1' }),
    ])
    await settle()

    let answerFirstLoad: (v: unknown) => void = () => {}
    const listFetch = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirstLoad = resolve)))
      .mockImplementation(() => Promise.resolve({ documents: [{ id: DOC_ID, file_id: 'file-1' }] }))
    const observer = new QueryObserver(queryClient, { queryKey: LIST_KEY, queryFn: listFetch, staleTime: 30_000 })
    const unsubscribe = observer.subscribe(() => {})
    expect(listFetch, 'the first list load is in flight').toHaveBeenCalledTimes(1)

    await triggerUpload(wrapper)
    await settle()
    // The stale first answer arrives only now, after the settle has finished.
    answerFirstLoad({ documents: [{ id: DOC_ID, file_id: null }] })
    await settle()

    expect(listFetch, 'a second list request was issued after the file was seen').toHaveBeenCalledTimes(2)
    const cached = queryClient.getQueryData<{ documents: { file_id: string | null }[] }>(LIST_KEY)
    expect(cached?.documents[0].file_id, 'the later answer, which has the file, is what the list keeps').toBe('file-1')
    unsubscribe()
  })

  it('removing a file refreshes the list too (the row may lose or change its thumbnail)', async () => {
    const file = { id: 'file-1', name: 'scan.png', mimetype: 'image/png', size: 5, rotation: 0 }
    const { wrapper, queryClient } = mountView([makeDoc({ file_count: 1, file_id: 'file-1', files: [file] as never })])
    const { listFetch, unsubscribe } = observeList(queryClient)
    await settle()
    expect(listFetch).toHaveBeenCalledTimes(1)

    await wrapper.findComponent({ name: 'FileActionMenu' }).vm.$emit('delete', file)
    expect(confirmDangerMock).toHaveBeenCalledTimes(1)
    await confirmDangerMock.mock.calls[0][0].accept()
    await settle()

    expect(deleteFileMock).toHaveBeenCalledWith('file-1')
    expect(listFetch, 'the list refetched after the removal').toHaveBeenCalledTimes(2)
    unsubscribe()
  })
})
