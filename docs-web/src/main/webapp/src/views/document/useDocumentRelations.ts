import { computed, ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryClient } from '@tanstack/vue-query'
import { useToast } from 'primevue/usetoast'
import {
  buildRelationsParams,
  listDocuments,
  swapRelation,
  updateDocument,
  type DocumentDetail,
  type DocumentListItem,
} from '../../api/document'
import { queryKeys } from '../../api/queryKeys'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useRelationSortStore } from '../../stores/relationSort'
import {
  sortRelations,
  type RelationSortDirection,
  type RelationSortField,
} from '../../utils/relationSort'

/**
 * A document's links to other documents: their order, the search for a new one, and every change.
 *
 * The VIEW calls this, not DocumentRelations. That component is removed while the document
 * reloads, and the chosen target and a running save have to outlive it.
 */
export function useDocumentRelations(doc: Ref<DocumentDetail | undefined>) {
  const { t } = useI18n()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { confirmDanger } = useConfirmDanger()
  const relationSortStore = useRelationSortStore()

  // --- Related documents ---
  // getDocument returns BOTH directions in `relations`: source=true is an outgoing relation
  // this document owns (removable here); source=false is incoming, owned by the OTHER document
  // (shown read-only — it must be removed from its source document's view).
  //
  // Both groups are projected through ONE order (#296). The reader picks it once and it follows
  // them from document to document for the session (`useRelationSortStore`).
  //
  // Until they do, the arrays are handed through UNSORTED. The backend already orders by title —
  // `RelationDao.getByDocumentId` ends in `order by d.DOC_TITLE_C` — but in the DATABASE's
  // collation, and re-collating that in the browser on mount would silently overrule the server on
  // exactly the case/accent pairs where the two disagree. A default that quietly reorders is not a
  // default. The collator therefore runs only for an explicit choice.
  function projectRelations(source: boolean) {
    const list = (doc.value?.relations ?? []).filter((r) => r.source === source)
    const sort = relationSortStore.sort
    return sort ? sortRelations(list, sort.field, sort.direction) : list
  }
  const outgoingRelations = computed(() => projectRelations(true))
  const incomingRelations = computed(() => projectRelations(false))

  // The control is offered only where it has something to reorder. The relations block renders
  // for EVERY writable document — including one with no relations at all — so an unconditional
  // control would put a dead affordance on that (screenshot-captured) surface. One relation per
  // direction is the same case: nothing to reorder, whichever way it points.
  const showRelationSort = computed(
    () => outgoingRelations.value.length > 1 || incomingRelations.value.length > 1,
  )
  // The neutral state is a real OPTION, not a placeholder on an empty model value: a placeholder
  // is a one-way door (nothing to click to get back), and PrimeVue's Select renders a null-valued
  // option as no-selection anyway. Same shape as the file grid's `manual` entry next door — hence a
  // string sentinel in the control, mapped to the store's `null` here rather than bound to it.
  const RELATION_SORT_SERVER = 'server'
  // `field:direction`, the same key shape the file grid's sort uses — one option per criterion and
  // way round, so the neutral entry and the orderings live in ONE flat list the Select can render.
  type RelationSortKey = typeof RELATION_SORT_SERVER | `${RelationSortField}:${RelationSortDirection}`

  const relationSortKey = computed<RelationSortKey>({
    get: () => {
      const sort = relationSortStore.sort
      // The assertion is the same one the grid's key does on the way back (`split(':') as [...]`):
      // TypeScript widens an interpolated string to `string`, and this is the single place the two
      // halves are joined.
      return sort ? (`${sort.field}:${sort.direction}` as RelationSortKey) : RELATION_SORT_SERVER
    },
    set: (key: RelationSortKey) => {
      if (key === RELATION_SORT_SERVER) {
        relationSortStore.sort = null
        return
      }
      const [field, direction] = key.split(':') as [RelationSortField, RelationSortDirection]
      relationSortStore.sort = { field, direction }
    },
  })
  // Creation date is the LINKED document's own (`relations[].create_date`, joined server-side), not
  // the date this document was linked to it: the reporter reads these lists to find the oldest or
  // newest of the documents on the other end.
  const relationSortOptions = computed(() => [
    { value: RELATION_SORT_SERVER as RelationSortKey, label: t('ui.relations.sort_default') },
    { value: 'title:asc' as RelationSortKey, label: t('ui.relations.sort_title_asc') },
    { value: 'title:desc' as RelationSortKey, label: t('ui.relations.sort_title_desc') },
    { value: 'create_date:asc' as RelationSortKey, label: t('ui.relations.sort_created_asc') },
    { value: 'create_date:desc' as RelationSortKey, label: t('ui.relations.sort_created_desc') },
  ])

  const relationSearchResults = ref<DocumentListItem[]>([])
  const selectedRelationTarget = ref<DocumentListItem | null>(null)
  const savingRelation = ref(false)

  async function completeRelationSearch(event: { query: string }) {
    const query = event.query.trim()
    if (!query || !doc.value) {
      relationSearchResults.value = []
      return
    }
    try {
      const { data } = await listDocuments({ search: query, limit: 10 })
      // Exclude self and any document already related (either direction).
      const relatedIds = new Set((doc.value.relations ?? []).map((r) => r.id))
      relationSearchResults.value = data.documents.filter(
        (d) => d.id !== doc.value!.id && !relatedIds.has(d.id),
      )
    } catch {
      relationSearchResults.value = []
    }
  }

  // Submit the FULL surviving outgoing id list (buildRelationsParams sends title + language,
  // which the backend requires, and relations_reset=true when the list is empty). Only outgoing
  // relations are reconciled by the backend — incoming ones are untouched.
  async function saveOutgoing(outgoingIds: string[]) {
    if (!doc.value) return
    const sourceId = doc.value.id
    // Delta of affected TARGETS, captured before the refetch replaces doc.value: an added
    // or removed target's own detail (its incoming list) changes with this mutation, so a
    // cached target view would render stale relations on in-app navigation if only the
    // source were invalidated.
    const prevIds = new Set(outgoingRelations.value.map((r) => r.id))
    const nextIds = new Set(outgoingIds)
    const affectedTargetIds = [
      ...outgoingIds.filter((id) => !prevIds.has(id)),
      ...[...prevIds].filter((id) => !nextIds.has(id)),
    ]
    savingRelation.value = true
    try {
      await updateDocument(
        sourceId,
        buildRelationsParams(doc.value.title, doc.value.language, outgoingIds),
      )
      queryClient.invalidateQueries({ queryKey: ['document', sourceId] })
      for (const id of affectedTargetIds) {
        queryClient.invalidateQueries({ queryKey: ['document', id] })
      }
      toast.add({ severity: 'success', summary: t('ui.relations.saved'), life: 2000 })
    } catch {
      toast.add({ severity: 'error', summary: t('ui.relations.failed_save'), life: 3000 })
    } finally {
      savingRelation.value = false
    }
  }

  async function handleAddRelation() {
    if (!selectedRelationTarget.value) return
    const ids = [...outgoingRelations.value.map((r) => r.id), selectedRelationTarget.value.id]
    await saveOutgoing(ids)
    selectedRelationTarget.value = null
    relationSearchResults.value = []
  }

  /**
   * Reverse a relation's direction (#191). The row is passed in its displayed orientation: an
   * outgoing row reads this document -> the related one, an incoming row the other way round, and
   * the endpoint always takes the pair in its CURRENT orientation. Both documents' details change
   * (the link leaves one outgoing list and joins the other's), so both are invalidated.
   *
   * WRITE on the counterpart document is unknown to the client — `doc.writable` describes only this
   * document — so the server is the sole authority and a refusal surfaces as an error toast.
   */
  async function handleSwapRelation(relation: { id: string; title: string; source: boolean }) {
    if (!doc.value?.writable) return
    const documentId = doc.value.id
    const fromId = relation.source ? documentId : relation.id
    const toId = relation.source ? relation.id : documentId
    savingRelation.value = true
    try {
      await swapRelation(fromId, toId)
      queryClient.invalidateQueries({ queryKey: queryKeys.document(documentId) })
      queryClient.invalidateQueries({ queryKey: queryKeys.document(relation.id) })
      toast.add({ severity: 'success', summary: t('ui.relations.swapped'), life: 2000 })
    } catch {
      toast.add({ severity: 'error', summary: t('ui.relations.failed_swap'), life: 3000 })
    } finally {
      savingRelation.value = false
    }
  }

  function confirmRemoveRelation(relation: { id: string; title: string }) {
    confirmDanger({
      message: t('ui.relations.remove_confirm', { title: relation.title }),
      header: t('ui.relations.remove'),
      icon: 'pi pi-link',
      accept: async () => {
        const ids = outgoingRelations.value.map((r) => r.id).filter((id) => id !== relation.id)
        await saveOutgoing(ids)
      },
    })
  }

  return {
    outgoingRelations,
    incomingRelations,
    showRelationSort,
    relationSortKey,
    relationSortOptions,
    relationSearchResults,
    selectedRelationTarget,
    savingRelation,
    completeRelationSearch,
    handleAddRelation,
    handleSwapRelation,
    confirmRemoveRelation,
  }
}

export type DocumentRelations = ReturnType<typeof useDocumentRelations>
