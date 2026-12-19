import type { Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryClient } from '@tanstack/vue-query'
import { useToast } from 'primevue/usetoast'
import { clearDocumentCover, setDocumentCover, type DocumentDetail } from '../../api/document'
import { deleteFile, renameFile, reorderFiles } from '../../api/file'
import { queryKeys } from '../../api/queryKeys'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { displayName } from '../../utils/fileName'

// Which view raised the reorder — the two own their optimistic order in different places
// (the list inside FileListTable, the grid in useFileGrid, because FileListTable is not
// mounted in grid mode), so confirm/rollback has to be routed rather than broadcast.
type ReorderSource = 'list' | 'grid'

interface OptimisticOrder {
  confirm: () => void
  rollback: () => void
}

/** The changes to a file that the grid and the list both offer. */
export function useFileActions(
  doc: Ref<DocumentDetail | undefined>,
  reorder: Record<ReorderSource, OptimisticOrder>,
) {
  const { t } = useI18n()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { confirmDanger } = useConfirmDanger()

  // Commit an inline rename requested by the grid tile or the list. Both edit surfaces
  // funnel through here — the single write boundary — so a read-only document (or a mid-
  // edit permission flip to read-only) can never issue a rename, whatever opened the editor.
  async function renameFileTo(fileId: string, name: string) {
    if (!doc.value?.writable) return
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      await renameFile(fileId, trimmed)
      queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] })
      toast.add({ severity: 'success', summary: t('ui.file_renamed'), life: 2000 })
    } catch {
      toast.add({ severity: 'error', summary: t('ui.failed_rename_file'), life: 3000 })
    }
  }

  // Persist an explicit drag reorder (the only order-persisting action) via the existing
  // reorder endpoint. On success the refetch re-seeds the raising view from the authoritative
  // order (so it survives reload); on failure that view rolls its optimistic order back to the
  // last saved sequence — never a false "saved".
  async function onReorderFiles(orderedIds: string[], source: ReorderSource = 'list') {
    const documentId = doc.value?.id
    if (!documentId) {
      // Nothing to persist against. The grid holds its in-flight lock until confirm/rollback, so
      // it has to be released here too — otherwise the handles never come back.
      if (source === 'grid') reorder.grid.rollback()
      return
    }
    try {
      await reorderFiles(documentId, orderedIds)
      toast.add({ severity: 'success', summary: t('ui.file_view.reorder_saved'), life: 2000 })
      // Release the in-flight lock so the drag re-enables promptly (before the refetch
      // settles); the optimistic order already equals the persisted one.
      if (source === 'grid') reorder.grid.confirm()
      else reorder.list.confirm()
      queryClient.invalidateQueries({ queryKey: ['document', documentId] })
    } catch {
      toast.add({ severity: 'error', summary: t('ui.file_view.reorder_failed'), life: 3000 })
      // Deterministic local rollback independent of the refetch (which may also fail).
      if (source === 'grid') reorder.grid.rollback()
      else reorder.list.rollback()
      queryClient.invalidateQueries({ queryKey: ['document', documentId] })
    }
  }

  function confirmDelete(file: { id: string; name: string | null }) {
    confirmDanger({
      message: t('ui.remove_file_confirm', { name: displayName(file.name, t) }),
      header: t('ui.remove_file'),
      accept: async () => {
        try {
          await deleteFile(file.id)
          queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] })
          // Removing the served file changes (or clears) the list row's thumbnail too (#343).
          queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
          toast.add({ severity: 'success', summary: t('ui.file_removed'), life: 2000 })
        } catch {
          toast.add({ severity: 'error', summary: t('ui.failed_remove_file'), life: 3000 })
        }
      },
    })
  }

  // Invalidate BOTH the document detail (this view's file_id_cover + served file_id) AND the documents
  // list (gallery/table/slide-over rows render the served file_id thumbnail), because setting or
  // clearing the cover changes which file the thumbnail resolves to.
  async function invalidateAfterCoverChange() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] }),
      queryClient.invalidateQueries({ queryKey: queryKeys.documents() }),
    ])
  }

  async function setCoverFor(file: { id: string }) {
    const documentId = doc.value?.id
    if (!documentId) return
    try {
      await setDocumentCover(documentId, file.id)
      await invalidateAfterCoverChange()
      toast.add({ severity: 'success', summary: t('ui.cover_set'), life: 2000 })
    } catch {
      toast.add({ severity: 'error', summary: t('ui.failed_set_cover'), life: 3000 })
    }
  }

  async function clearCoverFor() {
    const documentId = doc.value?.id
    if (!documentId) return
    try {
      await clearDocumentCover(documentId)
      await invalidateAfterCoverChange()
      toast.add({ severity: 'success', summary: t('ui.cover_cleared'), life: 2000 })
    } catch {
      toast.add({ severity: 'error', summary: t('ui.failed_set_cover'), life: 3000 })
    }
  }

  return {
    renameFileTo,
    onReorderFiles,
    confirmDelete,
    setCoverFor,
    clearCoverFor,
  }
}
