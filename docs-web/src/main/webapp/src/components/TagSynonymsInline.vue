<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * A tag's synonyms after its name in a tag tree (#322): "= kaputt, hin", at most three, then a
 * count of the rest; the full list is in the tooltip. Hidden from assistive technology — the trees
 * announce the synonyms as the node's description instead, so its NAME stays the tag name.
 */
const MAX_SHOWN = 3

const props = defineProps<{ synonyms: string[] }>()
const { t } = useI18n()

const shown = computed(() => props.synonyms.slice(0, MAX_SHOWN).join(', '))
const rest = computed(() => Math.max(0, props.synonyms.length - MAX_SHOWN))
</script>

<template>
  <span class="tag-synonyms" aria-hidden="true" :title="synonyms.join(', ')">= {{ shown }}{{ rest ? ` ${t('ui.tag_tree.synonyms_more', { count: rest })}` : '' }}</span>
</template>

<style scoped>
.tag-synonyms {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.75rem;
  font-weight: 400;
  color: var(--p-text-muted-color);
}
</style>
