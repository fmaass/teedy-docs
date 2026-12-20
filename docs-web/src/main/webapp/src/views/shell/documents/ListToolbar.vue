<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import Select from 'primevue/select'
import SelectButton from 'primevue/selectbutton'
import ToggleButton from 'primevue/togglebutton'
import DocumentSearchBar from '../../../components/DocumentSearchBar.vue'
import SavedFilters from '../../../components/SavedFilters.vue'
import SearchSynonymHint from '../../../components/SearchSynonymHint.vue'
import TagFilterChips from '../../../components/TagFilterChips.vue'
import { useTagFilterStore } from '../../../stores/tagFilter'
import { PAGE_SIZE_OPTIONS } from '../../../utils/pagination'
import type { ListLayout } from './useDocumentListState'

// Everything that decides which documents the list asks for and how it draws them.

defineProps<{ total: number }>()
const layout = defineModel<ListLayout>('layout', { required: true })
const pageSize = defineModel<number>('pageSize', { required: true })
const assignedToMe = defineModel<boolean>('assignedToMe', { required: true })
const favorites = defineModel<boolean>('favorites', { required: true })

const { t } = useI18n()
const tf = useTagFilterStore()

const layouts = computed<Array<{ value: ListLayout; label: string; icon: string }>>(() => [
  { value: 'list', label: t('ui.view.list'), icon: 'pi pi-list' },
  { value: 'compact', label: t('ui.view.compact'), icon: 'pi pi-bars' },
  { value: 'gallery', label: t('ui.view.gallery'), icon: 'pi pi-th-large' },
])
const pageSizes = PAGE_SIZE_OPTIONS.map((value) => ({ label: String(value), value }))
</script>

<template>
  <div class="address-bar">
    <DocumentSearchBar
      v-model="tf.searchText"
      :has-active-filters="tf.hasActiveFilters"
      :total-count="total"
      @clear="tf.clearFilters()"
      @confirm="tf.commitSearch()"
    />
    <TagFilterChips
      :selected-tags="tf.selectedTags"
      :excluded-tags="tf.excludedTags"
      :related-tags="tf.relatedTags"
      @remove-tag="tf.removeTag($event)"
      @toggle-tag="tf.toggleTag($event)"
    />
    <SearchSynonymHint :search-text="tf.debouncedText" :tags="tf.allTags" />

    <div class="wf-filter-row">
      <ToggleButton
        v-model="assignedToMe"
        :on-label="t('ui.workflow.assigned_to_me')"
        :off-label="t('ui.workflow.assigned_to_me')"
        on-icon="pi pi-sitemap"
        off-icon="pi pi-sitemap"
        size="small"
      />
      <ToggleButton
        v-model="favorites"
        :on-label="t('ui.favorite.filter')"
        :off-label="t('ui.favorite.filter')"
        on-icon="pi pi-star-fill"
        off-icon="pi pi-star"
        size="small"
      />
      <SavedFilters />
      <SelectButton
        v-model="layout"
        :options="layouts"
        option-label="label"
        option-value="value"
        data-key="value"
        :allow-empty="false"
        size="small"
        :aria-label="t('ui.view.toggle_label')"
        class="view-mode-toggle"
      >
        <template #option="{ option }">
          <i :class="option.icon" aria-hidden="true" />
          <span class="view-mode-label">{{ option.label }}</span>
        </template>
      </SelectButton>
      <Select
        v-model="pageSize"
        :options="pageSizes"
        option-label="label"
        option-value="value"
        size="small"
        :aria-label="t('ui.view.per_page_label')"
        class="per-page-select"
      >
        <template #value="{ value }">{{ t('ui.view.per_page', { count: value }) }}</template>
      </Select>
    </div>
  </div>
</template>

<style scoped>
.address-bar {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: var(--teedy-space-sm);
  padding: var(--teedy-space-md) var(--teedy-space-xl) 0;
}
/* The hint stays in the page while it is empty, because it is a live region; it must not add a gap then. */
.address-bar > .synonym-hint:empty {
  margin-top: calc(-1 * var(--teedy-space-sm));
}

/* Wraps instead of squeezing the labels or running out of a narrow window. */
.wf-filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--teedy-space-sm);
}
.wf-filter-row > * {
  flex-shrink: 0;
}
/* Three labelled choices are wider than a very narrow window; they wrap rather than run out of it. */
.view-mode-toggle {
  flex-wrap: wrap;
  max-width: 100%;
}

@media (max-width: 1023px) {
  .address-bar {
    padding-inline: var(--teedy-space-lg);
  }
}
@media (max-width: 639px) {
  .per-page-select {
    flex-basis: 100%;
  }
}
</style>
