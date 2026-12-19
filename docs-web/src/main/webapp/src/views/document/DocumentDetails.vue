<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import DOMPurify from 'dompurify'
import type { DocumentDetail } from '../../api/document'
import { formatDate } from '../../utils/formatters'

const props = defineProps<{ doc: DocumentDetail }>()

const { t } = useI18n()

const sanitizedDescription = computed(() => {
  if (!props.doc.description) return ''
  return DOMPurify.sanitize(props.doc.description)
})

// Custom metadata fields that actually carry a value on this document.
const metadataFields = computed(() =>
  (props.doc.metadata ?? []).filter((m) => m.value != null && m.value !== ''),
)

function formatMetadataValue(field: { type: string; value?: unknown }) {
  if (field.type === 'BOOLEAN') {
    return field.value ? t('yes') : t('no')
  }
  if (field.type === 'DATE') {
    return formatDate(Number(field.value))
  }
  return String(field.value)
}
</script>

<template>
  <!-- Two elements without a wrapper, so that they stay children of the view in its layout. -->
  <div v-if="doc.description" class="doc-description" v-html="sanitizedDescription" />

  <!-- Custom metadata -->
  <div v-if="metadataFields.length" class="doc-metadata">
    <h3 class="doc-metadata-heading">{{ t('ui.metadata.custom_fields') }}</h3>
    <dl class="metadata-list">
      <template v-for="field in metadataFields" :key="field.id">
        <dt class="metadata-name">{{ field.name }}</dt>
        <dd class="metadata-value">{{ formatMetadataValue(field) }}</dd>
      </template>
    </dl>
  </div>
</template>

<style scoped>
.doc-description {
  margin: 0 0 var(--teedy-space-xl);
  color: var(--p-text-color);
  line-height: 1.6;
}
/* Read-only description prose: sanitized to plain <ol>/<ul>; pin native markers
   and indent so lists show numbers / bullets exactly once, never clipped (#70). */
.doc-description :deep(ol) { list-style: decimal outside; padding-left: var(--teedy-document-list-indent); }
.doc-description :deep(ul) { list-style: disc outside; padding-left: var(--teedy-document-list-indent); }

.doc-metadata {
  margin: 0 0 var(--teedy-space-xl);
}
.doc-metadata-heading {
  margin: 0 0 var(--teedy-document-heading-gap);
  font-size: var(--teedy-font-size-lg);
  font-weight: 600;
}
.metadata-list {
  display: grid;
  grid-template-columns: minmax(120px, max-content) 1fr;
  gap: var(--teedy-document-label-gap) var(--teedy-space-lg);
  margin: 0;
}
.metadata-name {
  font-size: var(--teedy-font-size-sm);
  font-weight: 500;
  color: var(--p-text-muted-color);
}
.metadata-value {
  font-size: var(--teedy-font-size-md);
  color: var(--p-text-color);
  margin: 0;
  word-break: break-word;
}
</style>
