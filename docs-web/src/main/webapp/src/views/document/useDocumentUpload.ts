import { ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryClient } from '@tanstack/vue-query'
import { useToast } from 'primevue/usetoast'
import type { FileUploadUploaderEvent } from 'primevue/fileupload'
import type { DocumentDetail } from '../../api/document'
import { uploadFile } from '../../api/file'
import { queryKeys } from '../../api/queryKeys'
import { partitionByNameConflict, type FileConflict, type ConflictAction } from '../../utils/fileConflicts'
import { schedulePointerSettle } from './servingPointer'

/**
 * One document view's upload transaction: the batch, its lock and the name-conflict question.
 *
 * The VIEW calls this, not DocumentFileUpload. That component is removed while another document
 * loads, and a batch that is still sending or waiting for an answer has to outlive it.
 */
export function useDocumentUpload(doc: Ref<DocumentDetail | undefined>) {
  const { t } = useI18n()
  const toast = useToast()
  const queryClient = useQueryClient()

  const uploading = ref(false)
  const uploadProgress = ref<Record<number, number>>({})
  const uploadingNames = ref<string[]>([])
  const fileUploadRef = ref()
  // Whole-batch guard: true for the ENTIRE add-files flow — the actual upload AND the
  // (interactive) conflict resolution in between, during which `uploading` is briefly
  // false. It disables every add-file affordance and rejects a second batch, so a drop
  // arriving mid-resolution can never overwrite the single conflict resolver and strand
  // the first batch's undecided files.
  const busy = ref(false)

  // One upload job: a file, and — when the user chose "add as new version" for a name
  // conflict — the id of the file it supersedes (previousFileId → v(n+1)).
  interface UploadJob {
    file: File
    previousFileId?: string
  }

  // --- Name-conflict prompt (#117.2) -------------------------------------------------
  // A manual upload-bar drop whose name matches an existing active file of THIS document
  // is intercepted so the user can choose add-as-new-version / keep-both / cancel. The
  // dialog presents one conflict at a time; `askConflict` resolves when the user clicks.
  const conflictDialogVisible = ref(false)
  const conflictFileName = ref('')
  const conflictRemaining = ref(0)
  let conflictResolver: ((decision: { action: ConflictAction; applyToAll: boolean }) => void) | null =
    null

  function askConflict(
    fileName: string,
    remaining: number,
  ): Promise<{ action: ConflictAction; applyToAll: boolean }> {
    conflictFileName.value = fileName
    conflictRemaining.value = remaining
    conflictDialogVisible.value = true
    return new Promise((resolve) => {
      conflictResolver = resolve
    })
  }

  function onConflictDecision(decision: { action: ConflictAction; applyToAll: boolean }) {
    conflictDialogVisible.value = false
    const resolve = conflictResolver
    conflictResolver = null
    resolve?.(decision)
  }

  // Turn the conflicting drops into upload jobs by asking the user per conflict, honouring
  // an apply-to-all choice for the rest of the batch. A cancelled conflict is dropped.
  async function resolveConflicts(conflicts: FileConflict[]): Promise<UploadJob[]> {
    const jobs: UploadJob[] = []
    let bulkAction: ConflictAction | null = null
    for (let i = 0; i < conflicts.length; i++) {
      const conflict = conflicts[i]
      let action = bulkAction
      if (!action) {
        const decision = await askConflict(conflict.file.name, conflicts.length - i)
        action = decision.action
        if (decision.applyToAll) bulkAction = decision.action
      }
      if (action === 'version') jobs.push({ file: conflict.file, previousFileId: conflict.existing.id })
      else if (action === 'keep-both') jobs.push({ file: conflict.file })
      // 'cancel' → skip this file entirely.
    }
    return jobs
  }

  // Upload a batch of jobs sequentially with per-file progress. A stale-base 409 (the
  // version chain moved under an "add as new version" job) surfaces the reload path.
  async function runUploads(documentId: string, jobs: UploadJob[]) {
    if (!jobs.length) return
    uploading.value = true
    uploadProgress.value = {}
    uploadingNames.value = jobs.map((j) => j.file.name)
    try {
      // #119: the backend flags a content-identical upload (a renamed duplicate, or an identical new
      // version it collapsed) with duplicateKind='content' + duplicateOfId. Surface ONE non-blocking,
      // purely informational hint per batch — no action is taken server-side. Absent (feature off) it never fires.
      let duplicateHint: { name: string } | null = null
      for (let i = 0; i < jobs.length; i++) {
        uploadProgress.value[i] = 0
        const res = await uploadFile(
          documentId,
          jobs[i].file,
          (pct) => {
            uploadProgress.value[i] = pct
          },
          jobs[i].previousFileId,
        )
        uploadProgress.value[i] = 100
        const data = (res as { data?: { duplicateKind?: string; duplicateOfId?: string } } | undefined)?.data
        if (data?.duplicateKind === 'content' && !duplicateHint) {
          const existing = (doc.value?.files ?? []).find((f) => f.id === data.duplicateOfId)
          duplicateHint = { name: existing?.name ?? jobs[i].file.name }
        }
      }
      toast.add({ severity: 'success', summary: t('ui.files_uploaded'), life: 2000 })
      if (duplicateHint) {
        toast.add({
          severity: 'info',
          summary: t('ui.duplicate_content_hint', { name: duplicateHint.name }),
          life: 6000,
        })
      }
    } catch (e) {
      const status = (e as { response?: { status?: number } })?.response?.status
      const staleBase = status === 409
      toast.add({
        severity: 'error',
        summary: staleBase ? t('ui.versions.stale_base') : t('ui.upload_failed'),
        life: staleBase ? 4000 : 3000,
      })
    } finally {
      uploading.value = false
      uploadProgress.value = {}
      uploadingNames.value = []
      fileUploadRef.value?.clear()
      // Invalidate unconditionally: a mid-batch failure still uploaded earlier files,
      // and skipping the refetch would leave them invisible (users re-upload dupes).
      // Detached (not awaited) so the reconciliation never holds `busy` — the add-file
      // affordances and the conflict prompt must not wait on a background pointer write.
      schedulePointerSettle(queryClient, documentId)
      // The document list caches each row's served file (its thumbnail) for the query staleTime.
      // A list opened after the document was created but before this batch would otherwise come
      // back showing the file-less row (#343). Once per batch, here rather than per file, so a
      // multi-file drop marks the list stale once instead of refetching it after every file.
      void queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
    }
  }

  async function uploadAll(files: File[]) {
    // Reject a second batch while one is in flight (upload OR conflict resolution): the
    // conflict resolver is a single slot, so a concurrent batch would clobber it.
    if (!doc.value || !files.length || busy.value) return
    // Snapshot the id and existing-file names up front: the injected ref can be cleared
    // or refetched while the (possibly interactive) batch is in flight, but the version
    // bases and the target document must stay fixed to the drop moment.
    const documentId = doc.value.id
    const existing = (doc.value.files ?? []).map((f) => ({ id: f.id, name: f.name }))
    const { conflicts, fresh } = partitionByNameConflict(files, existing)

    busy.value = true
    try {
      // Non-conflicting files upload straight away — no prompt.
      await runUploads(documentId, fresh.map((f) => ({ file: f })))

      // Then resolve each name conflict with the user and upload the chosen jobs.
      if (conflicts.length) {
        const jobs = await resolveConflicts(conflicts)
        await runUploads(documentId, jobs)
      }
    } finally {
      busy.value = false
    }
  }

  async function handleUpload(event: FileUploadUploaderEvent) {
    const files = Array.isArray(event.files) ? event.files : [event.files]
    await uploadAll(files as File[])
  }

  // Camera capture: photos upload IMMEDIATELY via the same real PUT /api/file path,
  // BYPASSING the name-conflict prompt. That interception (#117.2) is scoped to the
  // manual upload bar; a camera capture keeps its prior add-a-new-file behavior even when
  // a same-named file already exists.
  async function onCameraCapture(captured: File[]) {
    if (!doc.value || !captured.length || busy.value) return
    const documentId = doc.value.id
    busy.value = true
    try {
      await runUploads(documentId, captured.map((f) => ({ file: f })))
    } finally {
      busy.value = false
    }
  }

  return {
    fileUploadRef,
    busy,
    uploading,
    uploadProgress,
    uploadingNames,
    conflictDialogVisible,
    conflictFileName,
    conflictRemaining,
    onConflictDecision,
    handleUpload,
    onCameraCapture,
  }
}

export type DocumentUpload = ReturnType<typeof useDocumentUpload>
