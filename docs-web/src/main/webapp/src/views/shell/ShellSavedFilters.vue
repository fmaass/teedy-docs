<script setup lang="ts">
import { computed, useId } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { SharedSavedFilterItem } from '../../api/savedfilter'
import { useSavedFilterList } from '../../composables/useSavedFilterList'
import ShellNavLink from './ShellNavLink.vue'

// Opens saved filters from any screen and does nothing else with them. It is not the control of the
// document list in a smaller place: that one corrects the address it finds, which only the list may do.
const emit = defineEmits<{ navigate: [] }>()

const route = useRoute()
const { t } = useI18n()
const { filters, sharedFilters, activeFilter, modifiedFilter, filterLocation } = useSavedFilterList()
const headingId = useId()

interface Row {
  id: string
  name: string
  query: string
  username?: string
  unavailable: boolean
}

// Copies, because sorting in place would reorder the cached answer under the document list.
const rows = computed<Row[]>(() => {
  const byName = <T extends { name: string }>(list: T[]) => [...list].sort((a, b) => a.name.localeCompare(b.name))
  return [
    ...byName(filters.value).map(({ id, name, query }) => ({ id, name, query, unavailable: false })),
    ...byName(sharedFilters.value).map(({ id, name, query, username, hidden_tag_count }: SharedSavedFilterItem) => ({
      id, name, query, username, unavailable: hidden_tag_count > 0,
    })),
  ]
})

// Another screen may use the same query keys for something of its own.
const onList = computed(() => route.name === 'documents')

const label = (row: Row) =>
  onList.value && modifiedFilter.value?.id === row.id
    ? t('ui.saved_filters.modified_label', { name: row.name })
    : row.name
</script>

<template>
  <div v-if="rows.length" class="panel-filters">
    <div :id="headingId" class="panel-heading">{{ t('ui.saved_filters.saved_label') }}</div>
    <ul :aria-labelledby="headingId" class="panel-filter-list">
      <li v-for="row in rows" :key="row.id" class="panel-filter">
        <!-- Still reachable by keyboard, so that the reason can be heard and not only seen. -->
        <span
          v-if="row.unavailable"
          role="link"
          tabindex="0"
          aria-disabled="true"
          class="panel-filter-unavailable"
          :aria-label="t('ui.saved_filters.unavailable_label', { name: row.name })"
          :title="t('ui.saved_filters.unavailable_label', { name: row.name })"
        >{{ row.name }}</span>
        <ShellNavLink
          v-else
          :to="filterLocation(row)"
          :label="label(row)"
          :title="label(row)"
          :current="onList && activeFilter?.id === row.id ? 'true' : undefined"
          class="panel-filter-link"
          @click="emit('navigate')"
        />
        <span v-if="row.username" class="panel-filter-owner">
          {{ t('ui.saved_filters.shared_by', { username: row.username }) }}
        </span>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.panel-filters {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
}

.panel-heading {
  padding: var(--teedy-space-xs) var(--teedy-space-sm);
  font-size: var(--teedy-font-size-xs);
  font-weight: 600;
  color: var(--p-text-muted-color);
}

/* Scrolls by itself after a handful, so that a long collection does not push the tags out of sight. */
.panel-filter-list {
  max-height: 9rem;
  margin: 0;
  padding: 0;
  overflow-y: auto;
  list-style: none;
}

.panel-filter {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-xs);
}
.panel-filter-link {
  flex: 1 1 auto;
}
.panel-filter-unavailable {
  flex: 1 1 auto;
  min-width: 0;
  padding: var(--teedy-space-xs) var(--teedy-space-sm);
  border-radius: var(--teedy-radius-sm);
  overflow: hidden;
  font-size: var(--teedy-font-size-sm);
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-decoration: line-through;
  color: var(--p-text-muted-color);
}
.panel-filter-unavailable:focus-visible {
  outline: var(--teedy-focus-ring);
  outline-offset: calc(-1 * var(--teedy-focus-ring-offset));
}

/* Two people may each have an "Invoices". Never more than its share of the row, because the name of the
   filter is what people look for. */
.panel-filter-owner {
  flex: 0 1 auto;
  max-width: 40%;
  padding-right: var(--teedy-space-sm);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--teedy-font-size-xs);
  color: var(--p-text-muted-color);
}
</style>
