<script setup lang="ts">
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'
import ToggleSwitch from 'primevue/toggleswitch'
import { useSynonymVisibility } from '../composables/useSynonymVisibility'

/** The one "Show synonyms" switch of the tag trees (#322); every copy drives the same setting. */
const { t } = useI18n()
const { visible, setVisible } = useSynonymVisibility()
// Several copies can be on the page at once (sidebar, mobile drawer, tag page).
const inputId = useId()
</script>

<template>
  <div class="synonym-toggle">
    <ToggleSwitch :inputId="inputId" :modelValue="visible" @update:modelValue="setVisible" />
    <label :for="inputId">{{ t('ui.tag_tree.show_synonyms') }}</label>
  </div>
</template>

<style scoped>
.synonym-toggle {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}

.synonym-toggle :deep(.p-toggleswitch) {
  flex-shrink: 0;
}

.synonym-toggle label {
  cursor: pointer;
}
</style>
