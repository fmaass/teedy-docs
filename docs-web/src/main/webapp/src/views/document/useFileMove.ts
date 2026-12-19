import { ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryClient } from '@tanstack/vue-query'
import { useToast } from 'primevue/usetoast'
import { listDocuments, type DocumentDetail, type DocumentListItem } from '../../api/document'
import { moveFile } from '../../api/file'
import { queryKeys } from '../../api/queryKeys'
import type { FileActionTarget } from '../../components/FileActionMenu.vue'

/**
 * Moving a file to another document.
 *
 * The VIEW calls this, not DocumentMoveDialog. That component is removed while the document
 * reloads, and the open dialog with its chosen target has to come back afterwards.
 */
export function useFileMove(doc: Ref<DocumentDetail | undefined>) {
  const { t } = useI18n()
  const toast = useToast()
  const queryClient = useQueryClient()

  // "Move to document…": a search-driven picker over documents. The rows carry no writable flag — the
  // server is the sole authority, so a target the caller cannot write to comes back as a 403 surfaced
  // through the error toast (no client-side pre-filter). Both the source and the destination document's
  // cached views change, so both are invalidated alongside the document list.
  const moveDialogVisible = ref(false)
  const fileToMove = ref<FileActionTarget | null>(null)
  const moveSearchResults = ref<DocumentListItem[]>([])
  const moveTarget = ref<DocumentListItem | null>(null)
  const movingFile = ref(false)

  // Generation counter for the picker's searches. A response may only publish when it is the newest
  // search OF THE CURRENT PICKER SESSION; any other write is harmful, because the AutoComplete
  // re-opens its overlay whenever its suggestions change while a search is pending. So a stale write
  // re-shows a dropdown — for the previous query, or for a session the user already dismissed and
  // reopened — and an out-of-order write replaces the live query's results with an older query's.
  // Opening the picker starts a new generation, and every search (including one whose query was
  // cleared) bumps it, so any request still in flight from before is superseded.
  let moveSearchSeq = 0

  function openMoveDialog(file: FileActionTarget) {
    fileToMove.value = file
    moveTarget.value = null
    moveSearchResults.value = []
    moveSearchSeq++
    moveDialogVisible.value = true
  }

  async function completeMoveSearch(event: { query: string }) {
    const seq = ++moveSearchSeq
    const isCurrent = () => seq === moveSearchSeq && moveDialogVisible.value
    const query = event.query.trim()
    if (!query || !doc.value) {
      moveSearchResults.value = []
      return
    }
    try {
      const { data } = await listDocuments({ search: query, limit: 10 })
      if (!isCurrent()) return
      // Exclude the current document — moving to the same document is rejected by the backend.
      moveSearchResults.value = data.documents.filter((d) => d.id !== doc.value!.id)
    } catch {
      if (!isCurrent()) return
      moveSearchResults.value = []
    }
  }

  async function confirmMove() {
    const sourceId = doc.value?.id
    const targetId = moveTarget.value?.id
    const fileId = fileToMove.value?.id
    if (!sourceId || !targetId || !fileId) return
    movingFile.value = true
    try {
      await moveFile(fileId, targetId)
      // Dismiss the modal as soon as the SERVER has confirmed the move — the user's action is
      // complete at that point. Holding a full-screen modal mask open across the cache refresh
      // (as this handler used to) makes dismissal hostage to three extra round trips: a slow or
      // failing refetch leaves the app pointer-blocked after a move that already succeeded.
      // Every sibling mutation here (rename, remove, reorder, relations) already invalidates
      // without gating its UI on the refetch.
      moveDialogVisible.value = false
      toast.add({ severity: 'success', summary: t('ui.file_moved'), life: 2000 })
      queryClient.invalidateQueries({ queryKey: queryKeys.document(sourceId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.document(targetId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
    } catch {
      toast.add({ severity: 'error', summary: t('ui.failed_move_file'), life: 3000 })
    } finally {
      movingFile.value = false
    }
  }

  return {
    moveDialogVisible,
    moveSearchResults,
    moveTarget,
    movingFile,
    openMoveDialog,
    completeMoveSearch,
    confirmMove,
  }
}

export type FileMove = ReturnType<typeof useFileMove>
