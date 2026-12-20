<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import Checkbox from 'primevue/checkbox'
import type { DataTableSortEvent } from 'primevue/datatable'
import Paginator from 'primevue/paginator'
import BulkActionBar from '../../../components/BulkActionBar.vue'
import DocumentCompactList from '../../../components/DocumentCompactList.vue'
import DocumentGallery from '../../../components/DocumentGallery.vue'
import DocumentSlideOver from '../../../components/DocumentSlideOver.vue'
import DocumentTable from '../../../components/DocumentTable.vue'
import EmptyState from '../../../components/EmptyState.vue'
import ErrorState from '../../../components/ErrorState.vue'
import TagQuickMenu from '../../../components/TagQuickMenu.vue'
import TagReductionDialog from '../../../components/TagReductionDialog.vue'
import { useTagFilterStore } from '../../../stores/tagFilter'
import ListControls from './ListControls.vue'
import ListToolbar from './ListToolbar.vue'
import { useBulkActions } from './useBulkActions'
import { useDocumentChanges } from './useDocumentChanges'
import { useDocumentActions } from './useDocumentActions'
import { useDocumentListState, type SortField } from './useDocumentListState'
import { useListKeys } from './useListKeys'

// The document list of the new shell. The three layouts draw the same page and the same selection, and every
// action is the same in all of them.

const { t } = useI18n()
const router = useRouter()
const tf = useTagFilterStore()

const list = useDocumentListState()
const { assignedToMe, favorites, titleFilter, sort, offset, pageSize, layout } = list
const { documents, visible, total, isLoading, isError, hasAnyFilter, selected, selectedIds, hiddenSelected } = list

const changes = useDocumentChanges()
const actions = useDocumentActions(list, changes)
const { tagMenu, tagMenuDocument, quickViewOpen, quickViewDocument, quickViewLoading, quickViewTags } = actions

const bulk = useBulkActions(list, changes)
const { busy, progress, downloading, reduction, reductionDialog } = bulk

const onKeydown = useListKeys(list, () => layout.value === 'gallery')

function onTableSort(event: DataTableSortEvent) {
  sort.value = { field: event.sortField as SortField, order: event.sortOrder === 1 ? 1 : -1 }
}
</script>

<template>
  <div class="doc-list-page">
    <!-- Nothing on the screen names it, so this does for assistive technology. -->
    <h1 class="p-hidden-accessible">{{ t('ui.documents') }}</h1>

    <ListToolbar
      v-model:layout="layout"
      v-model:page-size="pageSize"
      v-model:assigned-to-me="assignedToMe"
      v-model:favorites="favorites"
      :total="total"
    />

    <div v-if="selected.length" class="bulk-bar-wrap">
      <BulkActionBar
        :count="selected.length"
        :hidden="hiddenSelected"
        :busy="busy"
        :tags="tf.allTags"
        :progress="progress"
        :downloading="downloading"
        @add-tag="bulk.addTag"
        @reduce-tags="bulk.openReduction"
        @set-language="bulk.setLanguage"
        @download="bulk.download"
        @duplicate="bulk.duplicate"
        @delete="bulk.remove"
        @clear="list.clearSelection"
      />
    </div>

    <div class="doc-area">
      <ListControls
        v-if="documents.length"
        v-model:title-filter="titleFilter"
        v-model:sort="sort"
        :visible="visible.length"
        :loaded="documents.length"
        :selected="selected.length - hiddenSelected"
        :with-select-all="layout !== 'list'"
        @select-all="list.selectAllVisible"
      />

      <template v-if="documents.length || isLoading">
        <div class="doc-layout" @keydown="onKeydown">
          <DocumentTable
            v-if="layout === 'list'"
            selectable
            :selection="selected"
            :documents="visible"
            :total-records="total"
            :rows="pageSize"
            :first="offset"
            :loading="isLoading"
            :sort-field="sort.field"
            :sort-order="sort.order"
            @update:selection="(rows) => list.setSelected(rows.map(({ id }) => id))"
            @row-click="actions.open"
            @row-dblclick="actions.openFull"
            @row-context-menu="actions.showTagMenu"
            @sort="onTableSort"
          />
          <DocumentCompactList
            v-else-if="layout === 'compact'"
            :documents="visible"
            :selected-ids="selectedIds"
            :loading="isLoading"
            @toggle="list.toggle"
            @row-click="actions.open"
            @row-dblclick="actions.openFull"
            @row-context-menu="actions.showTagMenu"
          />
          <DocumentGallery
            v-else
            :documents="visible"
            :loading="isLoading"
            @card-click="actions.open"
            @card-dblclick="actions.openFull"
            @card-open-full="actions.openFull"
            @card-context-menu="actions.showTagMenu"
          >
            <template #select="{ document }">
              <Checkbox
                :model-value="selectedIds.has(document.id)"
                binary
                :aria-label="t('ui.view.select_document', { title: document.title })"
                class="card-select"
                @update:model-value="list.toggle(document.id)"
              />
            </template>
          </DocumentGallery>
        </div>

        <Paginator
          v-if="total > pageSize"
          v-model:first="offset"
          :rows="pageSize"
          :total-records="total"
          class="doc-paginator"
        />
      </template>

      <ErrorState v-else-if="isError" @retry="list.refetch()" />

      <!-- A new document would not match the filter, so under a filter there is no offer to add one. -->
      <EmptyState
        v-else
        icon="pi pi-inbox"
        :message="hasAnyFilter ? t('ui.no_documents_match') : t('ui.no_documents_yet')"
        :action-label="hasAnyFilter ? undefined : t('ui.add_first_document')"
        @action="router.push({ name: 'document-add' })"
      />
    </div>

    <TagReductionDialog
      v-if="reduction"
      ref="reductionDialog"
      :documents="reduction"
      @close="bulk.closeReduction"
      @reduced="bulk.onReduced"
    />
    <TagQuickMenu
      ref="tagMenu"
      :document="tagMenuDocument"
      :all-tags="tf.allTags"
      :tag-counts="tf.tagCounts"
      @add-tag="actions.addMenuTag"
      @remove-tag="actions.removeMenuTag"
    />
    <DocumentSlideOver
      v-model:visible="quickViewOpen"
      :loading="quickViewLoading"
      :document="quickViewDocument ?? null"
      :available-tags="quickViewTags"
      @add-tag="actions.addQuickViewTag"
      @remove-tag="actions.removeQuickViewTag"
      @open-full-view="quickViewDocument && actions.openFull(quickViewDocument)"
      @edit-document="actions.edit"
      @delete-document="actions.deleteFromQuickView"
    />
  </div>
</template>

<style scoped>
.doc-list-page {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.bulk-bar-wrap {
  flex-shrink: 0;
  padding: 0 var(--teedy-space-xl);
}
.doc-area {
  flex: 1;
  overflow-y: auto;
  padding: var(--teedy-space-md) var(--teedy-space-xl) var(--teedy-space-xl);
}

/* Over the corner of the picture, opposite the star. */
.card-select {
  position: absolute;
  top: var(--teedy-space-sm);
  left: var(--teedy-space-sm);
}
.doc-layout :deep(.doc-card:has(.p-checkbox-checked)) {
  border-color: var(--p-primary-color);
}

@media (max-width: 1023px) {
  .bulk-bar-wrap {
    padding-inline: var(--teedy-space-lg);
  }
  .doc-area {
    padding: var(--teedy-space-md) var(--teedy-space-lg) var(--teedy-space-lg);
  }
}
</style>
