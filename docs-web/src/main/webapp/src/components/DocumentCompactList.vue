<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import Checkbox from 'primevue/checkbox'
import type { DocumentListItem } from '../api/document'
import DocumentTitleCell from './DocumentTitleCell.vue'
import FavoriteStar from './FavoriteStar.vue'
import TagBadge from './TagBadge.vue'
import TagOverflow from './TagOverflow.vue'
import { languageLabel } from '../constants/languages'
import { useTagFilterStore } from '../stores/tagFilter'
import { formatDate } from '../utils/formatters'

// One line for each document and no picture, for many documents at a glance. It tells the same as the table
// and answers the same clicks.

defineProps<{
  documents: DocumentListItem[]
  selectedIds: ReadonlySet<string>
  loading?: boolean
}>()
const emit = defineEmits<{
  toggle: [id: string]
  rowClick: [document: DocumentListItem]
  rowDblclick: [document: DocumentListItem]
  rowContextMenu: [event: Event, document: DocumentListItem]
}>()

const { t } = useI18n()
const tf = useTagFilterStore()

/** Whether a click was meant for something in the line that answers it itself. */
function hitsControl(event: Event) {
  return event.target instanceof Element && event.target.closest('a, button, input, [role="button"]') !== null
}
</script>

<template>
  <ul v-if="documents.length" class="doc-compact" :aria-label="t('ui.documents')" :aria-busy="loading">
    <li
      v-for="document in documents"
      :key="document.id"
      class="doc-line"
      :class="{ 'is-selected': selectedIds.has(document.id) }"
      @click="(event) => hitsControl(event) || emit('rowClick', document)"
      @dblclick="(event) => hitsControl(event) || emit('rowDblclick', document)"
      @contextmenu="(event) => emit('rowContextMenu', event, document)"
    >
      <Checkbox
        :model-value="selectedIds.has(document.id)"
        binary
        :aria-label="t('ui.view.select_document', { title: document.title })"
        @update:model-value="emit('toggle', document.id)"
      />
      <FavoriteStar :document-id="document.id" :favorite="!!document.favorite" />
      <span class="line-title">
        <DocumentTitleCell
          :document="document"
          @open="emit('rowClick', document)"
          @open-full="emit('rowDblclick', document)"
        />
      </span>
      <span class="line-details">
        <span v-if="document.tags?.length" class="line-tags">
          <TagBadge
            v-for="tag in document.tags.slice(0, 3)"
            :key="tag.id"
            :name="tag.name"
            :color="tag.color"
            :icon="tag.icon"
            clickable
            @select="tf.selectTag(tag.id)"
          />
          <TagOverflow v-if="document.tags.length > 3" :tags="document.tags.slice(3)" />
        </span>
        <span class="line-language">{{ languageLabel(document.language) }}</span>
        <span class="line-files">{{ t('ui.n_files', document.file_count) }}</span>
        <span class="line-date">{{ formatDate(document.create_date) }}</span>
      </span>
    </li>
  </ul>
</template>

<style scoped>
.doc-compact {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--teedy-radius-lg);
  background: var(--p-content-background);
}

.doc-line {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-sm);
  padding: var(--teedy-space-xs) var(--teedy-space-md);
  font-size: var(--teedy-font-size-sm);
  cursor: pointer;
}
.doc-line + .doc-line {
  border-top: 1px solid var(--p-content-border-color);
}
.doc-line:hover,
.doc-line.is-selected {
  background: var(--p-content-hover-background);
}
.doc-line.is-selected {
  box-shadow: inset 3px 0 0 var(--p-primary-color);
}
/* Muted text is readable on the plain background only. */
.doc-line:is(:hover, .is-selected) :deep(.tag-overflow) {
  color: var(--p-text-color);
}

.line-title {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.line-details,
.line-tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--teedy-space-xs) var(--teedy-space-md);
}
.line-tags {
  column-gap: var(--teedy-space-xs);
}
/* Equal widths, so that the details form columns without a table. */
.line-language,
.line-files,
.line-date {
  min-width: 5rem;
}
.line-files,
.line-date {
  text-align: end;
}

/* Title on the first line, everything else on a second one. */
@media (max-width: 639px) {
  .doc-line {
    flex-wrap: wrap;
  }
  .line-details {
    flex-basis: 100%;
  }
  .line-language,
  .line-files,
  .line-date {
    min-width: 0;
  }
}
</style>
