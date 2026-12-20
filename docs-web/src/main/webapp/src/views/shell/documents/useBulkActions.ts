import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryClient } from '@tanstack/vue-query'
import { useConfirm } from 'primevue/useconfirm'
import { useToast } from 'primevue/usetoast'
import { deleteDocument, duplicateDocument, type DocumentListItem } from '../../../api/document'
import { getFileList, zipFilesBlob } from '../../../api/file'
import { queryKeys, tagCountKeys } from '../../../api/queryKeys'
import type { TagReductionReport } from '../../../api/tag'
import type TagReductionDialog from '../../../components/TagReductionDialog.vue'
import { useConfirmDanger } from '../../../composables/useConfirmDanger'
import { useAuthStore } from '../../../stores/auth'
import { runBulk, type BulkResult } from '../../../utils/bulkOps'
import { triggerBlobDownload } from '../../../utils/download'
import { formatBytes } from '../../../utils/formatters'
import type { DocumentChanges } from './useDocumentChanges'
import type { DocumentListState } from './useDocumentListState'

/**
 * The actions on all selected documents. Each one calls the server once per document.
 *
 * An action takes its documents when the user starts or confirms it. Whatever is ticked or loaded while it
 * runs is not part of it and stays as it is.
 */
export function useBulkActions(
  list: Pick<DocumentListState, 'selected' | 'hiddenSelected' | 'deselect'>,
  changes: DocumentChanges,
) {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const toast = useToast()
  const confirm = useConfirm()
  const { confirmDanger } = useConfirmDanger()
  const auth = useAuthStore()

  const progress = ref<[number, number] | null>(null)
  const downloading = ref(false)
  const working = ref(false)
  const reductionDialog = ref<InstanceType<typeof TagReductionDialog> | null>(null)
  const reducing = computed(() => reductionDialog.value?.running ?? false)
  // One for all actions, also while one is only getting ready.
  const busy = computed(() => working.value || reducing.value)

  function report({ succeeded, failed }: BulkResult) {
    const [ok, wrong] = [succeeded.length, failed.length]
    toast.add({
      severity: !wrong ? 'success' : ok ? 'warn' : 'error',
      summary: t('ui.bulk.done'),
      detail: wrong ? t('ui.bulk.summary_partial', { ok, failed: wrong }) : t('ui.bulk.summary_ok', { count: ok }),
      life: wrong ? 6000 : 3000,
    })
  }

  function refresh(documents: Array<{ id: string }>) {
    const changed = documents.map(({ id }) => queryKeys.document(id))
    for (const key of [queryKeys.documents(), ...tagCountKeys, ...changed]) {
      queryClient.invalidateQueries({ queryKey: key })
    }
  }

  /** Runs an action on the documents selected now, unless another one is under way. */
  async function start(action: (documents: DocumentListItem[]) => Promise<void>, documents = [...list.selected.value]) {
    if (!documents.length || busy.value) return
    working.value = true
    try {
      await action(documents)
    } finally {
      working.value = false
      progress.value = null
    }
  }

  async function runOnEach(documents: DocumentListItem[], action: (document: DocumentListItem) => Promise<unknown>) {
    progress.value = [0, documents.length]
    report(await runBulk(documents, action, (done, total) => (progress.value = [done, total])))
    list.deselect(documents.map(({ id }) => id))
    refresh(documents)
  }

  const addTag = (tagId: string) =>
    start((documents) => runOnEach(documents, ({ id }) => changes.addTag(id, tagId)))
  const setLanguage = (language: string) =>
    start((documents) => runOnEach(documents, ({ id }) => changes.setLanguage(id, language)))

  function remove() {
    const documents = [...list.selected.value]
    if (!documents.length || busy.value) return
    const question = t('ui.bulk.delete_confirm', { count: documents.length })
    const hidden = list.hiddenSelected.value
    confirmDanger({
      message: hidden ? `${question} (${t('ui.bulk.hidden_count', { count: hidden })})` : question,
      header: t('ui.bulk.delete'),
      accept: async () => {
        await start((chosen) => runOnEach(chosen, ({ id }) => deleteDocument(id)), documents)
        queryClient.invalidateQueries({ queryKey: queryKeys.trash() })
      },
    })
  }

  // ── Files of the selected documents ──
  async function filesOf(documents: DocumentListItem[]) {
    return (await Promise.all(documents.map(({ id }) => getFileList(id)))).flat()
  }

  /** Whether the copies fit into the quota; says why when they do not. */
  async function copiesFit(documents: DocumentListItem[]): Promise<boolean> {
    let required: number
    try {
      required = (await filesOf(documents)).reduce((sum, file) => sum + (file.size ?? 0), 0)
    } catch {
      // The server checks the quota itself; this estimate only explains a refusal in advance.
      return true
    }
    if (!auth.user) return true
    const { storage_quota: quota, storage_current: used } = auth.user
    const available = quota - used
    // The server takes neither a negative quota nor a negative usage.
    if (quota >= 0 && used >= 0 && required <= available) return true
    confirm.require({
      header: t('ui.bulk.duplicate'),
      message: t('ui.bulk.duplicate_quota', {
        required: formatBytes(required),
        available: formatBytes(Math.max(0, available)),
      }),
      icon: 'pi pi-exclamation-triangle',
      acceptProps: { label: t('ok'), severity: 'secondary' },
      rejectProps: { style: 'display: none' },
    })
    return false
  }

  const duplicate = () =>
    start(async (documents) => {
      if (await copiesFit(documents)) await runOnEach(documents, ({ id }) => duplicateDocument(id))
    })

  const download = () =>
    start(async (documents) => {
      downloading.value = true
      try {
        const ids = [...new Set((await filesOf(documents)).map(({ id }) => id))]
        if (!ids.length) {
          toast.add({ severity: 'warn', summary: t('ui.bulk.download_empty'), life: 3000 })
          return
        }
        triggerBlobDownload(await zipFilesBlob(ids), 'documents.zip')
      } catch {
        toast.add({ severity: 'error', summary: t('ui.bulk.download_failed'), life: 4000 })
      } finally {
        downloading.value = false
      }
    })

  // ── Reducing tags ──
  // A copy of the selection: a document that loses the tag the list is filtered by leaves the list, and its
  // title must stay in the report.
  const reduction = ref<Array<{ id: string; title: string }> | null>(null)

  function openReduction() {
    if (busy.value) return
    reduction.value = list.selected.value.map(({ id, title }) => ({ id, title }))
  }
  /** A dialog that is closed while it runs stays mounted without being shown: only it hears the answer. */
  let closed = false
  function closeReduction() {
    closed = reducing.value
    if (!closed) reduction.value = null
  }
  watch(reducing, (running) => {
    if (running || !closed) return
    closed = false
    reduction.value = null
  })
  function onReduced({ count }: TagReductionReport) {
    if (count) refresh(reduction.value ?? [])
  }

  return {
    busy,
    progress,
    downloading,
    addTag,
    setLanguage,
    remove,
    duplicate,
    download,
    reduction,
    reductionDialog,
    openReduction,
    closeReduction,
    onReduced,
  }
}
