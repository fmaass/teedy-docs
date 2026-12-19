<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import FileUpload from 'primevue/fileupload'
import CameraCaptureButton from '../../components/CameraCaptureButton.vue'
import FileConflictDialog from '../../components/FileConflictDialog.vue'
import UploadProgressList from '../../components/UploadProgressList.vue'
import type { DocumentUpload } from './useDocumentUpload'

const props = defineProps<{
  // The view's upload transaction. One object for the life of the view.
  upload: DocumentUpload
  writable: boolean
}>()

const { t } = useI18n()

const {
  fileUploadRef,
  busy,
  uploading,
  uploadProgress,
  uploadingNames,
  conflictDialogVisible,
  conflictFileName,
  conflictRemaining,
  onConflictDecision,
  handleUpload,
  onCameraCapture,
} = props.upload
</script>

<template>
  <!-- Upload + camera: write-only. A read-only viewer (share ACL / READ grant) must
       see no add-file affordance. -->
  <template v-if="writable">
    <!-- Upload zone -->
    <FileUpload
      ref="fileUploadRef"
      mode="advanced"
      :chooseLabel="t('ui.choose')"
      multiple
      customUpload
      auto
      :showUploadButton="false"
      :showCancelButton="false"
      :disabled="busy"
      @uploader="handleUpload"
      class="view-file-upload"
    >
      <template #empty>
        <div class="file-upload-empty">
          <i class="pi pi-cloud-upload" aria-hidden="true" />
          <span v-if="uploading">{{ t('ui.uploading') }}</span>
          <span v-else>{{ t('ui.drag_or_choose_upload') }}</span>
        </div>
      </template>
    </FileUpload>

    <!-- Camera capture: opens the device camera on mobile; photos upload at once. -->
    <CameraCaptureButton :disabled="busy" @capture="onCameraCapture" />

    <!-- Real per-file upload progress. -->
    <UploadProgressList v-if="uploading" :names="uploadingNames" :progress="uploadProgress" />
  </template>

  <!-- Upload-bar name-conflict prompt (#117.2). -->
  <FileConflictDialog
    v-model:visible="conflictDialogVisible"
    :file-name="conflictFileName"
    :remaining="conflictRemaining"
    @decide="onConflictDecision"
  />
</template>

<style scoped>
.view-file-upload {
  margin-top: var(--teedy-space-lg);
}

.file-upload-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--teedy-space-sm);
  padding: var(--teedy-space-md);
  font-size: var(--teedy-font-size-sm);
  color: var(--p-text-muted-color);
}
.file-upload-empty i {
  font-size: var(--teedy-font-size-xl);
}
</style>
