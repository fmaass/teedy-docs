<script setup lang="ts">
import Drawer from 'primevue/drawer'
import ShellBrand from './ShellBrand.vue'
import ShellNavigation from './ShellNavigation.vue'

const visible = defineModel<boolean>('visible', { required: true })
</script>

<template>
  <Drawer v-model:visible="visible" position="left" :showCloseIcon="true" class="mobile-panel-drawer">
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
