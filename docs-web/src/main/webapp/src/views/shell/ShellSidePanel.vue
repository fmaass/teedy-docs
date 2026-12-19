<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import Button from 'primevue/button'
import { destination } from '../../constants/navigation'
import { useResizablePanel } from '../../composables/useResizablePanel'
import ShellBrand from './ShellBrand.vue'
import ShellNavigation from './ShellNavigation.vue'

const router = useRouter()
const { t } = useI18n()
const { width, startDrag, onKeydown, reset } = useResizablePanel()
const addDestination = destination('document-add')
</script>

<template>
  <aside class="left-panel" :style="{ width: width + 'px', minWidth: width + 'px' }">
    <div class="panel-brand-row">
      <ShellBrand />
      <Button
        :icon="addDestination.icon"
        size="small"
        rounded
        class="panel-add"
        @click="router.push({ name: addDestination.routeName })"
        :aria-label="t(addDestination.labelKey)"
        v-tooltip.right="t(addDestination.labelKey)"
      />
    </div>

    <ShellNavigation />

    <div
      class="panel-resizer"
      role="separator"
      aria-orientation="vertical"
      tabindex="0"
      :aria-label="t('ui.resize_navigation')"
      :aria-valuenow="width"
      aria-valuemin="200"
      aria-valuemax="480"
      @pointerdown="startDrag"
      @keydown="onKeydown"
      @dblclick="reset"
    />
  </aside>
</template>

<style scoped>
.left-panel {
  position: relative;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--p-content-border-color);
  background: var(--p-content-background);
}

.panel-brand-row {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--teedy-space-sm);
  padding: var(--teedy-space-md) var(--teedy-space-lg);
}
/* The button keeps its size; the brand is what yields when the name is long. */
.panel-add {
  flex-shrink: 0;
}

.panel-resizer {
  position: absolute;
  top: 0;
  right: -3px;
  z-index: 5;
  width: 6px;
  height: 100%;
  cursor: col-resize;
  touch-action: none;
}
.panel-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  left: 2px;
  width: 2px;
  height: 100%;
  transition: background var(--teedy-duration-sm);
}
.panel-resizer:hover::after,
.panel-resizer:focus-visible::after {
  background: var(--p-primary-color);
}
.panel-resizer:focus-visible {
  outline: none;
}
</style>
