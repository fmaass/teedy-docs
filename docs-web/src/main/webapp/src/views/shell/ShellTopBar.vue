<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import Button from 'primevue/button'
import { destination } from '../../constants/navigation'
import type { ShellMode } from '../../composables/useNewShell'
import AboutDialog from '../../components/AboutDialog.vue'
import ShellAccountMenu from './ShellAccountMenu.vue'
import ShellSearch from './ShellSearch.vue'

defineProps<{ mode: ShellMode }>()

const { t } = useI18n()
const addDestination = destination('document-add')
const aboutVisible = ref(false)
const search = useTemplateRef('search')
defineExpose({ focusSearch: () => search.value?.focus(), openAbout: () => (aboutVisible.value = true) })
</script>

<template>
  <header class="top-bar">
    <ShellSearch ref="search" />
    <div class="top-bar-actions">
      <!-- A real link, so that a new document can be started in another tab. On a phone it is in the bar at
           the bottom. -->
      <Button
        v-if="mode !== 'bar'"
        as="router-link"
        :to="{ name: addDestination.routeName }"
        :icon="addDestination.icon"
        :label="mode === 'panel' ? t(addDestination.labelKey) : undefined"
        :aria-label="t(addDestination.labelKey)"
        size="small"
        class="top-bar-button"
        data-control="document-add"
      />
      <ShellAccountMenu @about="aboutVisible = true" />
    </div>
    <AboutDialog v-model:visible="aboutVisible" />
  </header>
</template>

<style scoped>
/* The configured navigation colour reaches the document as `--teedy-navbar-bg`, with a darkened variant
   for dark mode; without one the bar has the colour of the panels. */
.top-bar {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: var(--teedy-space-sm);
  padding: var(--teedy-space-sm) var(--teedy-space-lg);
  border-bottom: 1px solid var(--p-content-border-color);
  background: var(--teedy-navbar-bg, var(--p-content-background));
}
.top-bar-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: var(--teedy-space-xs);
  margin-left: auto;
}
.top-bar-button {
  flex-shrink: 0;
}
@media (max-width: 639px) {
  .top-bar {
    gap: var(--teedy-space-xs);
    padding: var(--teedy-space-xs) var(--teedy-space-sm);
  }
}
</style>
