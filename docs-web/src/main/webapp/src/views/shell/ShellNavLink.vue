<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { NavKey } from '../../constants/navigation'

// Without `to` it is a button of the same looks, for an entry that opens something over the screen.
// `current` is always handed to the link, also when it is undefined: the router compares paths only, so
// left to itself it would call every link to the document list the current page, whatever its filter.
defineProps<{
  to?: RouteLocationRaw
  label: string
  icon?: string
  current?: 'page' | 'true'
  /** Names the control, so that the focus finds its counterpart when the width exchanges the navigation. */
  control?: NavKey
  /** The label is only read out. */
  iconOnly?: boolean
}>()
</script>

<template>
  <component
    :is="to ? 'router-link' : 'button'"
    v-bind="to ? { to } : { type: 'button' }"
    class="panel-link"
    :class="{ active: current }"
    :aria-current="current"
    :data-control="control"
  >
    <i v-if="icon" :class="icon" aria-hidden="true" />
    <span :class="iconOnly ? 'p-hidden-accessible' : 'panel-link-label'">{{ label }}</span>
  </component>
</template>

<style scoped>
.panel-link {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--teedy-space-sm);
  min-width: 0;
  padding: var(--teedy-space-xs) var(--teedy-space-sm);
  border-radius: var(--teedy-radius-sm);
  font-size: var(--teedy-font-size-sm);
  line-height: 1.5;
  color: var(--p-text-muted-color);
  text-decoration: none;
  transition: background var(--teedy-duration-sm), color var(--teedy-duration-sm);
}
button.panel-link {
  width: 100%;
  border: none;
  background: none;
  font-family: inherit;
  text-align: start;
  cursor: pointer;
}
.panel-link:hover {
  background: var(--p-content-hover-background);
  color: var(--p-text-color);
  text-decoration: none;
}
.panel-link.active {
  background: color-mix(in srgb, var(--p-primary-color) 15%, transparent);
  /* Not the brand colour, which is too close to a tint of itself. */
  color: var(--p-text-color);
  font-weight: 600;
}
.panel-link.active i {
  color: var(--teedy-brand);
}
/* Inside the edge, because the panel scrolls and would cut off a ring around it. */
.panel-link:focus-visible {
  outline: var(--teedy-focus-ring);
  outline-offset: calc(-1 * var(--teedy-focus-ring-offset));
}
.panel-link i {
  flex-shrink: 0;
  width: 1.125rem;
  font-size: var(--teedy-font-size-md);
  text-align: center;
}
.panel-link-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
