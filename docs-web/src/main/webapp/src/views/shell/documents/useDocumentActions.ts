import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { useToast } from 'primevue/usetoast'
import { deleteDocument, getDocument, type DocumentListItem } from '../../../api/document'
import { queryKeys, tagCountKeys } from '../../../api/queryKeys'
import { fetchWatchingThumbnails } from '../../../api/thumbnailReadiness'
import type TagQuickMenu from '../../../components/TagQuickMenu.vue'
import { useConfirmDanger } from '../../../composables/useConfirmDanger'
import { useTagFilterStore } from '../../../stores/tagFilter'
import type { DocumentChanges } from './useDocumentChanges'
import type { DocumentListState } from './useDocumentListState'

// A single click waits this long, because a second one opens the document instead.
const DOUBLE_CLICK_MS = 250

/** What a click, a double click and a right click on one document of the list do. */
export function useDocumentActions(
  list: Pick<DocumentListState, 'documents' | 'addressQuery'>,
  changes: DocumentChanges,
) {
  const { t } = useI18n()
  const router = useRouter()
  const queryClient = useQueryClient()
  const toast = useToast()
  const { confirmDanger } = useConfirmDanger()
  const tf = useTagFilterStore()

  // ── Tags of one document ──
  async function changeTags(id: string, change: Promise<void>) {
    try {
      await change
    } catch {
      toast.add({ severity: 'error', summary: t('ui.failed_update_tags'), life: 3000 })
      return
    }
    for (const key of [queryKeys.documents(), queryKeys.document(id), ...tagCountKeys]) {
      queryClient.invalidateQueries({ queryKey: key })
    }
  }

  // ── Quick view ──
  const quickViewId = ref<string | null>(null)
  const quickViewOpen = ref(false)
  const {
    data: quickViewDocument,
    isLoading: quickViewLoading,
    error: quickViewError,
  } = useQuery({
    queryKey: computed(() => queryKeys.document(quickViewId.value!)),
    // The id comes from the key: a retry may run after the quick view has moved on to another document.
    queryFn: ({ queryKey }) => fetchWatchingThumbnails(() => getDocument(queryKey[1]).then((response) => response.data)),
    enabled: computed(() => quickViewOpen.value && quickViewId.value !== null),
  })

  watch(quickViewError, (error) => {
    if (!error || !quickViewOpen.value) return
    quickViewOpen.value = false
    toast.add({ severity: 'error', summary: t('ui.failed_to_load', { item: t('ui.item_document') }), life: 3000 })
  })

  const quickViewTags = computed(() => {
    if (!quickViewDocument.value) return []
    const assigned = new Set(quickViewDocument.value.tags?.map(({ id }) => id))
    return tf.allTags.filter(({ id }) => !assigned.has(id))
  })

  function addQuickViewTag(tagId: string) {
    const id = quickViewDocument.value?.id
    if (id && tagId) changeTags(id, changes.addTag(id, tagId))
  }
  function removeQuickViewTag(tagId: string) {
    const id = quickViewDocument.value?.id
    if (id && tagId) changeTags(id, changes.removeTag(id, tagId))
  }

  function closeQuickView() {
    quickViewOpen.value = false
    quickViewId.value = null
  }

  function deleteFromQuickView(id: string) {
    confirmDanger({
      message: t('ui.delete_document_confirm'),
      header: t('ui.delete_document'),
      accept: async () => {
        // Closed first, or the open quick view would ask for the document that is gone.
        closeQuickView()
        await queryClient.cancelQueries({ queryKey: queryKeys.document(id) })
        queryClient.removeQueries({ queryKey: queryKeys.document(id) })
        try {
          await deleteDocument(id)
        } catch {
          toast.add({ severity: 'error', summary: t('ui.failed_delete_document'), life: 3000 })
          return
        }
        for (const key of [queryKeys.documents(), queryKeys.trash(), ...tagCountKeys]) {
          queryClient.invalidateQueries({ queryKey: key })
        }
        toast.add({ severity: 'success', summary: t('ui.document_deleted'), life: 2000 })
      },
    })
  }

  // ── Opening ──
  let pendingClick: ReturnType<typeof setTimeout> | undefined

  function open(document: DocumentListItem) {
    clearTimeout(pendingClick)
    pendingClick = setTimeout(() => {
      quickViewId.value = document.id
      quickViewOpen.value = true
    }, DOUBLE_CLICK_MS)
  }

  function openFull({ id }: { id: string }) {
    clearTimeout(pendingClick)
    closeQuickView()
    router.push({ name: 'document-view', params: { id }, state: wayBack() })
  }

  /** What "back" on the document needs to return to this list and to name its filter. */
  function wayBack() {
    const text = tf.debouncedText.trim()
    const label = [...tf.selectedTags.map(({ name }) => name), ...(text ? [`"${text}"`] : [])].join(' · ')
    return {
      returnTo: router.resolve({ name: 'documents', query: list.addressQuery() }).fullPath,
      filterLabel: label || undefined,
    }
  }

  function edit(id: string) {
    router.push({ name: 'document-edit', params: { id } })
  }

  onBeforeUnmount(() => clearTimeout(pendingClick))

  // ── Tag menu ──
  const tagMenu = ref<InstanceType<typeof TagQuickMenu> | null>(null)
  const tagMenuId = ref<string | null>(null)
  // The live document, so that the menu follows every change of its tags.
  const tagMenuDocument = computed(() => list.documents.value.find(({ id }) => id === tagMenuId.value) ?? null)

  function showTagMenu(event: Event, document: DocumentListItem) {
    // Shift and right click is the way to the browser's own menu.
    if (!(event instanceof MouseEvent) || event.shiftKey) return
    event.preventDefault()
    tagMenuId.value = document.id
    tagMenu.value?.show(event)
  }
  function addMenuTag(tagId: string) {
    const id = tagMenuDocument.value?.id
    if (id) changeTags(id, changes.addTag(id, tagId))
  }
  function removeMenuTag(tagId: string) {
    const id = tagMenuDocument.value?.id
    if (id) changeTags(id, changes.removeTag(id, tagId))
  }

  watch(list.documents, () => {
    if (tagMenuId.value === null || tagMenuDocument.value) return
    tagMenu.value?.hide()
    tagMenuId.value = null
  })

  return {
    open,
    openFull,
    edit,
    quickViewOpen,
    quickViewDocument,
    quickViewLoading,
    quickViewTags,
    addQuickViewTag,
    removeQuickViewTag,
    deleteFromQuickView,
    tagMenu,
    tagMenuDocument,
    showTagMenu,
    addMenuTag,
    removeMenuTag,
  }
}
