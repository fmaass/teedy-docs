import { computed, onUnmounted, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { DocumentDetail } from '../../api/document'
import { sortFiles, type FileSortField, type FileSortDirection } from '../../utils/fileSort'

type DocFile = NonNullable<DocumentDetail['files']>[number]

/**
 * The grid's order, sort, drag and inline rename.
 *
 * The VIEW calls this, not DocumentFileGrid. That component is removed while the list is shown,
 * and the chosen sort and an order that is still being saved have to outlive it.
 */
export function useFileGrid(
  doc: Ref<DocumentDetail | undefined>,
  renameFileTo: (fileId: string, name: string) => Promise<void>,
  persistOrder: (orderedIds: string[]) => Promise<void>,
) {
  const { t } = useI18n()

  // Grid-tile inline rename. The grid uses a compact per-card editor (the list has its own
  // in-cell editor); both funnel through renameFileTo for the real mutation.
  const gridRenamingId = ref<string | null>(null)
  const gridRenameValue = ref('')
  function startGridRename(file: { id: string; name: string | null }) {
    if (!doc.value?.writable) return
    gridRenamingId.value = file.id
    // Empty-seed a null-name file so it is named from scratch and commit's trim() never sees null.
    gridRenameValue.value = file.name ?? ''
  }
  function cancelGridRename() {
    gridRenamingId.value = null
    gridRenameValue.value = ''
  }
  function commitGridRename(fileId: string) {
    if (gridRenamingId.value !== fileId) return
    // Guard the commit too: a permission refetch to read-only WHILE the editor is open
    // must not let Enter/blur fire the write.
    if (!doc.value?.writable) return cancelGridRename()
    const name = gridRenameValue.value.trim()
    const original = doc.value?.files?.find((f) => f.id === fileId)?.name
    if (name && name !== original) void renameFileTo(fileId, name)
    cancelGridRename()
  }

  // --- Grid drag reorder (#211) -------------------------------------------------------
  // The list reorders through PrimeVue DataTable's `rowReorder` (FileListTable:299), which has
  // no equivalent in a CSS grid, so the grid reorders with native HTML5 drag-and-drop — the same
  // primitive PdfPageOrganizer:224 uses — off a dedicated per-tile handle. What IS shared with
  // the list is the persistence contract, and only that: one POST /file/reorder carrying the
  // COMPLETE id order, an optimistic local order, and a deterministic rollback on failure.
  //
  // The optimistic order has to live here rather than in FileListTable, because in grid mode
  // that component is not mounted at all: `fileListRef` is null, so the confirm/rollback calls
  // below would land on nothing and a rejected persist would leave the grid showing an order
  // the server refused.
  // Above this count the handles are withdrawn, exactly as in the list (FileListTable:65).
  // It is not a rendering cap — every tile always renders — it guards the reorder contract:
  // the endpoint needs the complete id order, and a drag across hundreds of tiles is
  // error-prone and easy to drop files from.
  const GRID_REORDER_LIMIT = 100

  // Working copy of the grid's order, re-seeded from every refetch (the backend returns the
  // files in their persisted `order`), so a saved reorder survives a reload and a rejected one
  // is replaced by the authoritative order as soon as the refetch lands.
  const gridOrderedFiles = ref<DocFile[]>([])
  // The order in effect BEFORE the last optimistic drag: a failed persist rolls back to exactly
  // this sequence, independently of whether the refetch that follows also succeeds.
  let gridOrderBeforeDrag: DocFile[] = []
  // Serialize reorders: only ONE may be in flight. While a persist is pending the handles are
  // withdrawn, so a second drag can never overwrite the single pre-drag snapshot (which would
  // let a late failure roll back to the wrong order). ONLY confirm/rollback clears it — a
  // refetch must not, or a sibling mutation's refresh would re-open the door mid-POST.
  const gridReorderPending = ref(false)
  // The tile a drag started on. Only an ARMED tile sets it (see onGridCardMouseDown), which is
  // what keeps every other control on a tile an ordinary control: a drag that did not begin on a
  // handle (an image's native drag, a text selection, a file dragged in from the desktop) leaves
  // this null, and every drop below is then inert.
  const gridDragIndex = ref<number | null>(null)
  // The tile the pointer is currently over, for the drop-target outline.
  const gridDragOverId = ref<string | null>(null)

  // A file-set refresh that arrived while the grid's order was FROZEN. It is remembered rather
  // than applied, and reconciled once the freeze lifts. Any sibling mutation — a rename, a
  // rotation, the upload poll, another tab — invalidates the document query, so such a refresh can
  // land at any instant.
  let gridPendingRefresh: DocFile[] | null = null

  // The order is frozen for as long as anything is holding an index into it:
  //   * an ACTIVE DRAG (dragstart → drop/dragend) holds `gridDragIndex`, a position in THIS
  //     sequence. Re-seed underneath it and that index silently names a different file: the drop
  //     would move — and POST — the wrong one.
  //   * a PENDING PERSIST holds the optimistic order the in-flight request is about to confirm.
  // Outside both, a refresh is authoritative and applied at once.
  const gridOrderFrozen = () => gridDragIndex.value !== null || gridReorderPending.value

  watch(
    () => doc.value?.files,
    (files) => {
      const next = [...(files ?? [])]
      if (gridOrderFrozen()) {
        gridPendingRefresh = next
        return
      }
      gridOrderedFiles.value = next
    },
    { immediate: true },
  )

  // Apply a held-back refresh once nothing holds the order any more. A drag that ended without a
  // persist (cancelled, dropped on its own tile, dropped outside) unfreezes here; a drag that DID
  // persist stays frozen and is reconciled by confirm/rollback instead.
  function releaseGridRefresh() {
    if (gridOrderFrozen()) return
    const fresh = gridPendingRefresh
    gridPendingRefresh = null
    if (fresh) gridOrderedFiles.value = fresh
  }

  // --- Grid transient sort (#211) -------------------------------------------------------
  // The list view has a transient column sort (FileListTable:103); the grid had none, so the same
  // files could not be ordered the same way in the two views. This is that missing half, and it is
  // deliberately the SAME KIND of thing: view-only, never persisted, never near POST /file/reorder,
  // and cleared back to the manual order by an explicit choice.
  //
  // It is a PROJECTION, not a second order: `gridOrderedFiles` — the optimistic manual order the
  // whole reorder contract above is built on — is read, cloned and sorted, never written. Every
  // freeze/refresh/confirm/rollback path therefore keeps working on the manual order exactly as
  // before, and the projection simply re-derives afterwards. With no sort active the projection IS
  // the manual array (same reference), so the tile indices the drag handlers take stay indices into
  // `gridOrderedFiles`.
  const GRID_SORT_MANUAL = 'manual'
  type GridSortKey = typeof GRID_SORT_MANUAL | `${FileSortField}:${FileSortDirection}`

  // The criteria the LIST offers as sortable columns (FileListTable's `sortable` Columns) minus
  // Uploader, which no tile displays — the grid card shows a name, a size-free preview and a date,
  // so an uploader sort would reorder tiles by something invisible on them.
  const gridSortKey = ref<GridSortKey>(GRID_SORT_MANUAL)
  const gridSortOptions = computed(() => [
    { value: GRID_SORT_MANUAL as GridSortKey, label: t('ui.file_view.sort_manual') },
    { value: 'name:asc' as GridSortKey, label: t('ui.file_view.sort_name_asc') },
    { value: 'name:desc' as GridSortKey, label: t('ui.file_view.sort_name_desc') },
    { value: 'create_date:asc' as GridSortKey, label: t('ui.file_view.sort_date_asc') },
    { value: 'create_date:desc' as GridSortKey, label: t('ui.file_view.sort_date_desc') },
    { value: 'size:asc' as GridSortKey, label: t('ui.file_view.sort_size_asc') },
    { value: 'size:desc' as GridSortKey, label: t('ui.file_view.sort_size_desc') },
  ])

  const gridSort = computed<{ field: FileSortField; direction: FileSortDirection } | null>(() => {
    if (gridSortKey.value === GRID_SORT_MANUAL) return null
    const [field, direction] = gridSortKey.value.split(':') as [FileSortField, FileSortDirection]
    return { field, direction }
  })

  // Returning `gridOrderedFiles.value` UNWRAPPED (not a copy) in the manual case is load-bearing,
  // not an optimisation: the drag handlers index into the manual order, so the rendered list has to
  // be that very array whenever a drag is possible at all.
  const gridDisplayFiles = computed(() =>
    gridSort.value
      ? sortFiles(gridOrderedFiles.value, gridSort.value.field, gridSort.value.direction)
      : gridOrderedFiles.value,
  )

  // Eligibility parity with the list (FileListTable:157): a writable document, the COMPLETE
  // unfiltered/unsorted order, under the size threshold, and no persist in flight. The sort clause
  // is the grid's analogue of the list's `!sortField` — a drop into a sorted projection has no
  // meaningful target index, and the endpoint needs the complete MANUAL order.
  const gridReorderEnabled = computed(
    () =>
      !!doc.value?.writable &&
      !gridSort.value &&
      gridOrderedFiles.value.length <= GRID_REORDER_LIMIT &&
      !gridReorderPending.value,
  )


  // A drag ends with a pointer release over a tile, which the browser may follow with a click on
  // whatever sits under it — the preview button, a rotation control, the action menu. Exactly ONE
  // such click is swallowed: within this window AND only inside the card that was dragged, which
  // is the card the drop leaves under the pointer. A click anywhere else in the grid is the
  // user's own and must go through, even in the same millisecond.
  const GRID_DROP_CLICK_SUPPRESS_MS = 300
  let gridDropAt = 0
  // The card element the current drag started from, and the one the last drop landed. Held as
  // elements, not ids, so the check is a plain DOM containment test against the click target.
  let gridDragCard: HTMLElement | null = null
  let gridDroppedCard: HTMLElement | null = null

  // A tile becomes a drag source ONLY for a gesture that began on its handle, and stops being one
  // the moment any other mousedown lands on it. This is the same arming trick PrimeVue's DataTable
  // uses for the list's row handle (`onRowMouseDown`, datatable/index.mjs:5580) — and it is not a
  // stylistic choice: a nested `draggable` handle inside the tile starts no drag at all (measured
  // against the running app — dragging such a handle fires no dragstart, while an armed card fires
  // the full dragstart/dragenter/dragover chain). It is set imperatively, like PrimeVue's, because
  // a reactive attribute would not be in the DOM before the browser decides whether to drag.
  // The currently armed card, and the document-level release that always finds it. A press can
  // end anywhere — off the tile, off the grid, outside the window — and in those cases neither the
  // card's mouseup nor its mouseleave-with-no-button ever fires, so a card-scoped listener alone
  // leaves the tile armed. The document listener exists ONLY while something is armed.
  let gridArmedCard: HTMLElement | null = null

  function disarmGridCard() {
    if (gridArmedCard) gridArmedCard.draggable = false
    gridArmedCard = null
    document.removeEventListener('mouseup', onGridDocumentMouseUp)
  }

  function onGridDocumentMouseUp() {
    // A real drag never gets here: the browser ends it with dragend and delivers no mouseup.
    if (gridDragIndex.value !== null) return
    disarmGridCard()
  }

  function onGridCardMouseDown(event: MouseEvent) {
    const card = event.currentTarget as HTMLElement
    const origin = event.target as HTMLElement | null
    const arm = !!(gridReorderEnabled.value && origin?.closest('.file-card-drag-handle'))
    // Every press re-evaluates the arming, so whatever was armed before is released first.
    disarmGridCard()
    card.draggable = arm
    if (!arm) return
    gridArmedCard = card
    document.addEventListener('mouseup', onGridDocumentMouseUp)
  }

  // A press on the handle that produced no drag (a plain click) must not leave the card armed.
  //
  // Only ever with NO button held. A mouseleave WITH the button down is the pointer being carried
  // off the tile by the very gesture that is about to become a drag, and Chromium dispatches that
  // boundary crossing BEFORE it turns the move into a dragstart: disarming there cancels every
  // drag at its first pixel. Measured — an unguarded mouseleave disarm made the e2e grid reorder
  // fail on both viewports (no drop, no persist) while every other file-panel spec stayed green.
  // `buttons` is 0 on mouseup too, so the one guard covers both events.
  function onGridCardDisarm(event: MouseEvent) {
    if (event.buttons !== 0 || gridDragIndex.value !== null) return
    const card = event.currentTarget as HTMLElement | null
    if (card) card.draggable = false
    disarmGridCard()
  }

  function onGridDragStart(index: number, event: DragEvent) {
    // An unarmed tile is not draggable, so the browser fires no dragstart on it at all; asserting
    // it here as well is what makes "the handle is the only drag origin" a checkable invariant
    // rather than a property of the arming code alone.
    const card = event.currentTarget as HTMLElement | null
    if (!gridReorderEnabled.value || !card?.draggable) return
    gridDragIndex.value = index
    gridDragCard = card
    // Firefox starts no drag at all unless the dataTransfer carries something. The payload is
    // never read back — the index above is the source of truth.
    if (event.dataTransfer) {
      event.dataTransfer.setData('text/plain', gridOrderedFiles.value[index]?.id ?? '')
      event.dataTransfer.effectAllowed = 'move'
    }
  }

  function onGridDragOver(fileId: string, event: DragEvent) {
    // Only a tile drag may be dropped here. Without preventDefault the browser rejects the drop
    // outright; WITH it unconditionally, a tile would also start accepting the OS file drags
    // that belong to the upload dropzone.
    if (gridDragIndex.value === null) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    if (gridDragOverId.value !== fileId) gridDragOverId.value = fileId
  }

  function onGridDragLeave(fileId: string) {
    if (gridDragOverId.value === fileId) gridDragOverId.value = null
  }

  function onGridDrop(index: number) {
    const from = gridDragIndex.value
    gridDragIndex.value = null
    gridDragOverId.value = null
    if (from === null) {
      // Not a tile drag (nothing was armed), so nothing was frozen by it either.
      releaseGridRefresh()
      return
    }
    // Any completed drag arms the click suppressor — including one that changes nothing, which
    // still ends over a tile control. It is armed for the DRAGGED card, which the reorder leaves
    // sitting under the pointer; every other tile stays clickable.
    gridDropAt = Date.now()
    gridDroppedCard = gridDragCard
    if (gridReorderEnabled.value && from !== index) {
      const next = [...gridOrderedFiles.value]
      const [moved] = next.splice(from, 1)
      next.splice(index, 0, moved)
      // Snapshot BEFORE applying the optimistic order, so a rejected persist reverts to exactly
      // the last sequence the server acknowledged.
      gridOrderBeforeDrag = [...gridOrderedFiles.value]
      gridReorderPending.value = true
      gridOrderedFiles.value = next
      void persistOrder(next.map((f) => f.id))
    }
    // A persist takes the freeze over (confirm/rollback reconciles); a drop that persisted
    // nothing has to lift it here, or a refresh held back mid-drag would never be applied.
    releaseGridRefresh()
  }

  function onGridDragEnd(event: DragEvent) {
    gridDragIndex.value = null
    gridDragOverId.value = null
    gridDragCard = null
    // Disarm: the tile stops being a drag source until a handle mousedown arms it again.
    const card = event.currentTarget as HTMLElement | null
    if (card) card.draggable = false
    disarmGridCard()
    // A drag that ended without a drop (cancelled with Escape, released outside the grid) leaves
    // the order frozen and a refresh possibly held back — lift it.
    releaseGridRefresh()
  }

  function onGridClickCapture(event: MouseEvent) {
    const dropped = gridDroppedCard
    if (!dropped) return
    if (Date.now() - gridDropAt >= GRID_DROP_CLICK_SUPPRESS_MS) {
      gridDroppedCard = null
      return
    }
    // Scope: only the card that was just dropped. A click on ANY other tile in the same window is
    // the user's own — swallowing it would eat a preview, a rotation or an action-menu press on a
    // file the drag never touched.
    const target = event.target as Node | null
    if (!target || !dropped.contains(target)) return
    // One click only: disarm before swallowing, so a drop can never eat two.
    gridDroppedCard = null
    gridDropAt = 0
    event.stopPropagation()
    event.preventDefault()
  }

  // Called when POST /file/reorder resolves: the optimistic order already equals the persisted
  // one, so this releases the in-flight lock and reconciles any refresh that landed meanwhile
  // (the post-persist refetch re-seeds authoritatively shortly after).
  function confirmGridReorder() {
    gridReorderPending.value = false
    const fresh = gridPendingRefresh
    gridPendingRefresh = null
    if (!fresh) return
    // That refresh was computed BEFORE the server applied this reorder: its file SET is newer,
    // its ORDER is stale. So reconcile rather than replace — keep the sequence the server just
    // acknowledged for the files that survive, and append whatever the refresh brought (which is
    // where the backend appends a new file anyway). Replacing wholesale would bounce every tile
    // back to the pre-drag order until the post-persist refetch lands.
    const byId = new Map(fresh.map((f) => [f.id, f]))
    const kept = gridOrderedFiles.value.flatMap((f) => {
      const current = byId.get(f.id)
      return current ? [current] : []
    })
    const known = new Set(gridOrderedFiles.value.map((f) => f.id))
    gridOrderedFiles.value = [...kept, ...fresh.filter((f) => !known.has(f.id))]
  }

  // Called when POST /file/reorder rejects: restore the last order the server acknowledged and
  // release the lock, regardless of whether the refetch that follows succeeds.
  function rollbackGridReorder() {
    const fresh = gridPendingRefresh
    gridPendingRefresh = null
    // A refresh that landed mid-flight is a NEWER baseline than the pre-drag snapshot — that
    // snapshot can name files the refresh deleted, and miss ones it added — and it carries the
    // pre-reorder order, which is exactly what a rollback wants. Prefer it when there is one.
    gridOrderedFiles.value = fresh ?? [...gridOrderBeforeDrag]
    gridReorderPending.value = false
  }

  // The armed-card release lives on `document`, so it outlives the view unless removed.
  onUnmounted(disarmGridCard)

  return {
    gridRenamingId,
    gridRenameValue,
    startGridRename,
    cancelGridRename,
    commitGridRename,
    gridDragOverId,
    gridSortKey,
    gridSortOptions,
    gridDisplayFiles,
    gridReorderEnabled,
    onGridCardMouseDown,
    onGridCardDisarm,
    onGridDragStart,
    onGridDragOver,
    onGridDragLeave,
    onGridDrop,
    onGridDragEnd,
    onGridClickCapture,
    confirmGridReorder,
    rollbackGridReorder,
  }
}

export type FileGrid = ReturnType<typeof useFileGrid>
