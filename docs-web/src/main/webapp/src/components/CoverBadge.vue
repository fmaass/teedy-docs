<script setup lang="ts">
import { useI18n } from 'vue-i18n'

// Marks the file that was chosen as the cover of its document.
const { t } = useI18n()
</script>

<template>
  <span class="cover-badge">
    <i class="pi pi-image" aria-hidden="true" />
    {{ t('ui.cover_badge') }}
  </span>
</template>

<style scoped>
.cover-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--teedy-space-xs);
  flex: 0 0 auto;
  padding: 0 var(--teedy-space-sm);
  border-radius: var(--teedy-radius-sm);
  font-size: var(--teedy-font-size-xs);
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.02em;
  color: var(--p-primary-contrast-color);
  background: var(--p-primary-color);
  vertical-align: middle;
}

.cover-badge .pi {
  font-size: var(--teedy-font-size-xs);
}
</style>
