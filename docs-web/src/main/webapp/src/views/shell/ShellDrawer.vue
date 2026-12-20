<script setup lang="ts">
import { onBeforeUnmount, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Drawer from 'primevue/drawer'
import { focusMenuControl } from '../../composables/useNewShell'
import ShellBrand from './ShellBrand.vue'

const { t } = useI18n()
const visible = defineModel<boolean>('visible', { required: true })

// Where the shell puts the navigation. It stays there while the drawer slides out.
const body = useTemplateRef('body')
const navigation = shallowRef<HTMLElement | null>(null)
watch(body, (el) => {
  if (el) navigation.value = el
})
defineExpose({ navigation })

// The focus goes away with the drawer, and a keyboard user would start again at the top of the page. It
// returns to what opened the drawer, unless the screen or a question has taken it in the meantime. A change
// of the width may have exchanged that button for another one.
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
  if (!focused || focused === document.body || focused.closest('.mobile-panel-drawer')) {
    if (opener?.isConnected) opener.focus()
    else focusMenuControl()
  }
  opener = null
}
function onHidden() {
  navigation.value = null
  returnFocus()
}

// The drawer stops listening for Escape only after it has slid out, which it does not do when the panel
// replaces it while it is open.
const drawer = useTemplateRef('drawer')
onBeforeUnmount(() => {
  ;(drawer.value as unknown as { unbindDocumentKeyDownListener(): void } | null)?.unbindDocumentKeyDownListener()
})
</script>

<template>
  <Drawer
    ref="drawer"
    v-model:visible="visible"
    position="left"
    :showCloseIcon="true"
    class="mobile-panel-drawer"
    :aria-label="t('ui.nav.primary')"
    @after-hide="onHidden"
  >
    <template #header>
      <ShellBrand @click="visible = false" />
    </template>
    <div ref="body" class="mobile-panel-body" />
  </Drawer>
</template>

<style scoped>
.mobile-panel-body {
  display: flex;
  flex-direction: column;
  height: 100%;
}
</style>
