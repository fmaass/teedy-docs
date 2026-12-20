<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import Checkbox from 'primevue/checkbox'
import IconField from 'primevue/iconfield'
import InputIcon from 'primevue/inputicon'
import InputText from 'primevue/inputtext'
import Select from 'primevue/select'
import type { ListSort } from './useDocumentListState'

// The row above the documents: what can be done with the loaded page, the same in every layout.

const props = defineProps<{
  visible: number
  loaded: number
  /** How many of the shown documents are selected. */
  selected: number
  /** The table has this box in its header. */
  withSelectAll: boolean
}>()
const titleFilter = defineModel<string>('titleFilter', { required: true })
const sort = defineModel<ListSort>('sort', { required: true })
const emit = defineEmits<{ selectAll: [on: boolean] }>()

const { t } = useI18n()

const orders = computed(() => [
  { label: t('ui.relations.sort_created_desc'), value: 'create_date:-1' },
  { label: t('ui.relations.sort_created_asc'), value: 'create_date:1' },
  { label: t('ui.relations.sort_title_asc'), value: 'title:1' },
  { label: t('ui.relations.sort_title_desc'), value: 'title:-1' },
])
const order = computed({
  get: () => `${sort.value.field}:${sort.value.order}`,
  set: (value) => {
    const [field, direction] = value.split(':')
    sort.value = { field: field as ListSort['field'], order: direction === '1' ? 1 : -1 }
  },
})

const allSelected = computed(() => props.visible > 0 && props.selected === props.visible)
</script>

<template>
  <div class="quick-filter-row">
    <Checkbox
      v-if="withSelectAll"
      :model-value="allSelected"
      :indeterminate="selected > 0 && !allSelected"
      :disabled="visible === 0"
      binary
      :aria-label="t('ui.view.select_all')"
      class="select-all"
      @update:model-value="emit('selectAll', !allSelected)"
    />
    <IconField>
      <InputIcon class="pi pi-filter" />
      <InputText
        v-model="titleFilter"
        :placeholder="t('ui.quick_filter.placeholder')"
        :aria-label="t('ui.quick_filter.aria_label')"
        class="quick-filter-input"
        size="small"
      />
    </IconField>
    <span v-if="titleFilter.trim()" class="quick-filter-count">
      {{ t('ui.quick_filter.count', { visible, total: loaded }) }}
    </span>
    <Select
      v-model="order"
      :options="orders"
      option-label="label"
      option-value="value"
      size="small"
      :aria-label="t('ui.view.sort_label')"
      class="sort-select"
    />
  </div>
</template>

<style scoped>
.quick-filter-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--teedy-space-sm) var(--teedy-space-md);
  margin-bottom: var(--teedy-space-md);
}
.quick-filter-input {
  width: 16rem;
  max-width: 100%;
}
.quick-filter-count {
  color: var(--p-text-muted-color);
  font-size: var(--teedy-font-size-sm);
}
.sort-select {
  margin-inline-start: auto;
}

/* Stays in view while the documents scroll under it. A negative margin to cover the padding above would move
   the row down even where nothing is scrolled. One pixel wider than the narrow layouts, as it always was. */
@media (max-width: 1024px) {
  .quick-filter-row {
    position: sticky;
    top: 0;
    z-index: 2;
    margin-bottom: 0;
    padding-bottom: var(--teedy-space-md);
    background: var(--p-surface-50);
  }
  .dark-mode .quick-filter-row {
    background: var(--p-surface-950);
  }
}
</style>
