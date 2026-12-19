<script setup lang="ts">
import { watch } from 'vue'
import Drawer from 'primevue/drawer'
import ShellBrand from './ShellBrand.vue'
import ShellNavigation from './ShellNavigation.vue'

const visible = defineModel<boolean>('visible', { required: true })

// The focus goes away with the drawer, and a keyboard user would start again at the top of the page. It
// returns to what opened the drawer, unless the screen or a question has taken it in the meantime.
let opener: HTMLElement | null = null
watch(
  visible,
  (open) => {
    if (open) opener = document.activeElement as HTMLElement | null
  },
  { flush: 'sync' },
)
function returnFocus() {
  const focused = document.activeElement
  if (!focused || focused === document.body || focused.closest('.mobile-panel-drawer')) opener?.focus()
  opener = null
}
</script>

<template>
  <Drawer
    v-model:visible="visible"
    position="left"
    :showCloseIcon="true"
    class="mobile-panel-drawer"
    @after-hide="returnFocus"
  >
    <template #header>
      <ShellBrand @click="visible = false" />
    </template>
    <div class="mobile-panel-body">
      <ShellNavigation @navigate="visible = false" />
    </div>
  </Drawer>
</template>

<style scoped>
.mobile-panel-body {
  display: flex;
  flex-direction: column;
  height: 100%;
}
</style>
