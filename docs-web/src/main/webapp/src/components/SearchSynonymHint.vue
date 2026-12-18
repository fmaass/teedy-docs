<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { type Tag } from '../api/tag'
import { resolveSynonymTerms } from '../utils/tagSynonyms'

/**
 * Under the document search: which tag a `tag:` term that names a synonym searched for (#322).
 * Only explains — the result list is the server's. resolveSynonymTerms states the cases it
 * vouches for; everything else gets no line.
 */
const props = defineProps<{ searchText: string; tags: Tag[] }>()
const { t } = useI18n()

const resolutions = computed(() => resolveSynonymTerms(props.searchText, props.tags))
</script>

<template>
  <!-- Always in the DOM, so a screen reader announces a line appearing in it; and EMPTY when
       there is nothing to say (no whitespace either), so it takes no room in the address bar. -->
  <div class="synonym-hint" aria-live="polite"><p v-for="r in resolutions" :key="`${r.excluded}:${r.tag.id}:${r.term}`" class="synonym-hint-item">{{ t(r.excluded ? 'ui.search.synonym_excluded' : 'ui.search.synonym_resolved', { term: r.term, tag: r.tag.name }) }}</p></div>
</template>

<style scoped>
.synonym-hint {
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}

.synonym-hint-item {
  margin: 0;
}
</style>
