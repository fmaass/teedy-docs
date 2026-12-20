<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { destination } from '../../constants/navigation'
import { useShellPlaces } from '../../composables/useNewShell'

defineProps<{ drawerOpen: boolean }>()
const emit = defineEmits<{ search: []; openDrawer: [] }>()

const { t } = useI18n()
const { places } = useShellPlaces()
const documents = computed(() => places.value.documents)
const add = destination('document-add')
</script>

<template>
  <nav class="shell-bottom-bar" :aria-label="t('ui.nav.primary')">
    <router-link
      :to="documents.to"
      class="bar-item"
      :class="{ active: documents.current }"
      :aria-current="documents.current"
      data-control="documents"
    >
      <i :class="documents.icon" aria-hidden="true" />
      <span class="bar-label">{{ documents.label }}</span>
    </router-link>
    <button type="button" class="bar-item" data-control="search" @click="emit('search')">
      <i class="pi pi-search" aria-hidden="true" />
      <span class="bar-label">{{ t('ui.nav.search') }}</span>
    </button>
    <router-link
      :to="{ name: add.routeName }"
      class="bar-item"
      :aria-label="t(add.labelKey)"
      data-control="document-add"
    >
      <i :class="add.icon" aria-hidden="true" />
      <span class="bar-label">{{ t('ui.nav.add') }}</span>
    </router-link>
    <button
      type="button"
      class="bar-item"
      data-control="menu"
      aria-haspopup="dialog"
      :aria-expanded="drawerOpen"
      @click="emit('openDrawer')"
    >
      <i class="pi pi-bars" aria-hidden="true" />
      <span class="bar-label">{{ t('ui.nav.more') }}</span>
    </button>
  </nav>
</template>

<style scoped>
/* A row of the page and not a layer above it, so it hides nothing and every dialog and drawer covers it. */
.shell-bottom-bar {
  flex-shrink: 0;
  display: flex;
  border-top: 1px solid var(--p-content-border-color);
  background: var(--p-content-background);
  /* The strip at the edge of the screen that belongs to the gestures of the phone. */
  padding-bottom: env(safe-area-inset-bottom, 0);
}
.bar-item {
  flex: 1 1 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--teedy-space-xs);
  min-width: 0;
  min-height: 3.5rem;
  padding: var(--teedy-space-xs);
  border: 0;
  font: inherit;
  font-size: var(--teedy-font-size-xs);
  color: var(--p-text-color);
  background: transparent;
  text-decoration: none;
  cursor: pointer;
}
.bar-item:hover {
  color: var(--p-text-color);
  background: var(--p-content-hover-background);
  text-decoration: none;
}
.bar-item.active {
  font-weight: 600;
  background: color-mix(in srgb, var(--p-primary-color) 15%, transparent);
}
/* Inside the edge, because the window ends there. */
.bar-item:focus-visible {
  outline: var(--teedy-focus-ring);
  outline-offset: calc(-1 * var(--teedy-focus-ring-offset));
}
.bar-item i {
  font-size: var(--teedy-font-size-xl);
}
.bar-label {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
