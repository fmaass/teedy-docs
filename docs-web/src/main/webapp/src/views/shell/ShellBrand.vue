<script setup lang="ts">
import { useShellBrand } from '../../composables/useShell'

const { brandDestination, brandName, brandLogoUrl, logoBroken } = useShellBrand()
</script>

<template>
  <router-link :to="{ name: brandDestination.routeName }" class="panel-brand" data-control="brand">
    <img
      v-if="brandLogoUrl && !logoBroken"
      :src="brandLogoUrl"
      class="panel-brand-logo"
      alt=""
      @error="logoBroken = true"
    />
    <span class="panel-brand-name">{{ brandName }}</span>
  </router-link>
</template>

<style scoped>
.panel-brand {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-sm);
  /* Lets the name shorten with an ellipsis: a flex item does not shrink below its content otherwise. */
  min-width: 0;
  font-size: var(--teedy-font-size-xl);
  font-weight: 700;
  color: var(--p-primary-color);
  letter-spacing: -0.02em;
  text-decoration: none;
}
.panel-brand:hover {
  text-decoration: none;
  opacity: 0.85;
}
/* An uploaded logo can have any proportions, so it is bounded on both axes. */
.panel-brand-logo {
  flex: 0 0 auto;
  height: 1.5rem;
  max-width: 2.5rem;
  width: auto;
  object-fit: contain;
}
.panel-brand-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
