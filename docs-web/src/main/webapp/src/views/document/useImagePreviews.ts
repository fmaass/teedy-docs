import { nextTick, onUnmounted, ref, watch, type Ref } from 'vue'
import type { DocumentDetail } from '../../api/document'
import { getFileList } from '../../api/file'
import { usePreviewQueue } from '../../composables/usePreviewQueue'
import { createProcessingPoller, shouldPoll } from '../../utils/fileProcessing'

/**
 * The pictures on the grid's image cards, from the first request until they are released.
 *
 * The VIEW calls this, not DocumentFileGrid: the pictures stay loaded while the list is shown.
 */
export function useImagePreviews(
  doc: Ref<DocumentDetail | undefined>,
  effectiveRotation: (file: { id: string; rotation?: number }) => number,
) {
  function isImage(mime: string) {
    return mime.startsWith('image/')
  }

  const previewQueue = usePreviewQueue()
  const previewObjectUrls = ref<Record<string, string>>({})
  const previewCardRefs = ref<Record<string, HTMLElement>>({})
  let observer: IntersectionObserver | null = null

  function revokeAllObjectUrls() {
    for (const url of Object.values(previewObjectUrls.value)) {
      URL.revokeObjectURL(url)
    }
    previewObjectUrls.value = {}
  }

  function setPreviewCardRef(fileId: string, el: HTMLElement | null) {
    if (el) {
      previewCardRefs.value[fileId] = el
      observer?.observe(el)
    }
  }

  function loadPreview(fileId: string, rotation: number | undefined, priority: number) {
    previewQueue
      .enqueue(fileId, 'web', priority, undefined, rotation)
      .then((blob) => {
        if (!blob) return
        // Replace any blob URL already held for this file — the processing-time
        // placeholder the data endpoint served (HTTP 200 for a not-yet-generated
        // raster) when re-enqueued after processing finishes — revoking the stale
        // one first so a re-enqueue never leaks an object URL.
        const prev = previewObjectUrls.value[fileId]
        if (prev) URL.revokeObjectURL(prev)
        previewObjectUrls.value[fileId] = URL.createObjectURL(blob)
      })
  }

  function setupObserver() {
    observer?.disconnect()
    if (typeof IntersectionObserver === 'undefined') {
      observer = null
      return
    }
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const fileId = (entry.target as HTMLElement).dataset.fileId
          if (!fileId) continue
          if (entry.isIntersecting) {
            previewQueue.reprioritize(fileId, 0)
          }
        }
      },
      { rootMargin: '200px' },
    )
  }

  function loadAllImagePreviews() {
    previewQueue.cancel()
    revokeAllObjectUrls()
    setupObserver()

    const files = doc.value?.files ?? []
    for (const file of files) {
      if (!file.mimetype.startsWith('image/')) continue
      loadPreview(file.id, effectiveRotation(file), 1)
    }
  }

  // --- Processing poll -------------------------------------------------------------
  // A freshly uploaded (or reprocessed) file has its web/thumb rasters generated
  // asynchronously. Until they exist the data endpoint answers with a bundled
  // placeholder image at HTTP 200, so the first preview fetch caches the placeholder
  // blob and nothing would ever refresh it. While any file is still processing we
  // poll /file/list, and when a file flips processing -> done we re-enqueue that
  // file's preview so the real raster replaces the cached placeholder. Non-image
  // files carry no queued raster preview, so a flip only re-enqueues images.
  const processingByFile = new Map<string, boolean>()

  const poller = createProcessingPoller(async (isDisposed) => {
    const documentId = doc.value?.id
    if (!documentId) return false

    let items
    try {
      items = await getFileList(documentId)
    } catch {
      // Transient failure — keep polling while local state still says processing.
      return [...processingByFile.values()].some(Boolean)
    }

    // The await above may have resolved after unmount; bail before re-enqueuing.
    if (isDisposed()) return false

    const fileById = new Map((doc.value?.files ?? []).map((f) => [f.id, f]))
    for (const item of items) {
      const wasProcessing = processingByFile.get(item.id) === true
      const nowProcessing = item.processing === true
      processingByFile.set(item.id, nowProcessing)
      if (wasProcessing && !nowProcessing) {
        const file = fileById.get(item.id)
        if (file && isImage(file.mimetype)) {
          // Foreground priority — the user is looking at this document now.
          loadPreview(item.id, effectiveRotation(file), 0)
        }
      }
    }

    return shouldPoll(items)
  })

  // Seed the per-file processing state from the current document detail (its files
  // carry the same live `processing` flag) and start polling if anything is still
  // processing. Runs on every file-set change so a new upload re-seeds and re-arms.
  function syncProcessing() {
    const files = doc.value?.files ?? []
    processingByFile.clear()
    for (const file of files) {
      processingByFile.set(file.id, (file as { processing?: boolean }).processing === true)
    }
    poller.ensurePolling([...processingByFile.values()].some(Boolean))
  }

  watch(
    () => doc.value?.id,
    () => {
      nextTick(() => {
        loadAllImagePreviews()
        syncProcessing()
      })
    },
    { immediate: true },
  )

  // The key is SORTED, so it describes the file SET and each file's rotation — the two things
  // that decide which previews have to be (re)fetched — and not their order. Unsorted, a
  // reorder (#211) changed the key, and the reload below cancels the queue and revokes every
  // object URL: every image in the grid would blank out and refetch after each drag, for an
  // order the previews do not depend on.
  watch(
    () => doc.value?.files?.map((f) => `${f.id}:${effectiveRotation(f)}`).sort().join(','),
    (next, prev) => {
      if (next !== prev)
        nextTick(() => {
          loadAllImagePreviews()
          syncProcessing()
        })
    },
  )

  onUnmounted(() => {
    poller.dispose()
    previewQueue.cancel()
    revokeAllObjectUrls()
    observer?.disconnect()
    observer = null
    // An in-flight pointer reconciliation is deliberately NOT retired here: it lives at module
    // scope and is bounded on its own, because leaving the document is exactly when the list
    // still needs its final refresh (#343).
  })

  return {
    previewObjectUrls,
    setPreviewCardRef,
  }
}
