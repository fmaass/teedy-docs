<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import Button from 'primevue/button'
import { useShellPlaces } from '../../composables/useNewShell'
import ShellNavLink from './ShellNavLink.vue'

// The main places as icons. Whatever an icon cannot stand for, such as the tags and the saved filters, is in
// the drawer that the first button opens.
defineProps<{ drawerOpen: boolean }>()
const emit = defineEmits<{ openDrawer: [] }>()

const { t } = useI18n()
const { places } = useShellPlaces()
</script>

<template>
  <nav class="shell-rail" :aria-label="t('ui.nav.primary')">
    <Button
      v-tooltip.right="t('ui.nav.expand')"
      icon="pi pi-bars"
      text
      severity="secondary"
      class="rail-item rail-menu"
      data-control="menu"
      aria-haspopup="dialog"
      :aria-expanded="drawerOpen"
      :aria-label="t('ui.nav.expand')"
      @click="emit('openDrawer')"
    />
    <ShellNavLink
      v-for="place in places"
      :key="place.control"
      v-tooltip.right="place.label"
      v-bind="place"
      iconOnly
      class="rail-item"
    />
  </nav>
</template>

<style scoped>
.shell-rail {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: var(--teedy-space-xs);
  padding: var(--teedy-space-sm);
  /* A window can be low as well as narrow. */
  overflow-y: auto;
  border-right: 1px solid var(--p-content-border-color);
  background: var(--p-content-background);
}
.shell-rail .rail-item {
  flex-shrink: 0;
  justify-content: center;
  width: 2.5rem;
  height: 2.5rem;
  color: var(--p-text-color);
}
.shell-rail .rail-item :deep(.pi) {
  font-size: var(--teedy-font-size-lg);
}
</style>
