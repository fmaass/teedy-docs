<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import AutoComplete from 'primevue/autocomplete'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import type { FileMove } from './useFileMove'

const props = defineProps<{
  // The view's controller for the move. One object for the life of the view.
  move: FileMove
}>()

const { t } = useI18n()

const {
  moveDialogVisible,
  moveSearchResults,
  moveTarget,
  movingFile,
  completeMoveSearch,
  confirmMove,
} = props.move
</script>

<template>
  <!-- Move a file to another document (#175). The picker searches all documents; the server enforces
       WRITE on the destination, so no client-side pre-filter narrows the results. -->
  <Dialog
    v-model:visible="moveDialogVisible"
    modal
    :header="t('ui.move_file')"
    :style="{ width: '30rem' }"
  >
    <AutoComplete
      v-model="moveTarget"
      :suggestions="moveSearchResults"
      optionLabel="title"
      forceSelection
      fluid
      size="small"
      :placeholder="t('ui.move_search_placeholder')"
      @complete="completeMoveSearch"
    >
      <template #option="{ option }">
        <div class="relation-search-result">
          <i class="pi pi-file" aria-hidden="true" />
          <span>{{ option.title }}</span>
        </div>
      </template>
    </AutoComplete>
    <template #footer>
      <Button :label="t('cancel')" text @click="moveDialogVisible = false" />
      <Button
        :label="t('ui.move_confirm')"
        icon="pi pi-arrow-right"
        :disabled="!moveTarget"
        :loading="movingFile"
        @click="confirmMove"
      />
    </template>
  </Dialog>
</template>

<style scoped>
.relation-search-result {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-sm);
  width: 100%;
  font-size: var(--teedy-font-size-md);
}
</style>
