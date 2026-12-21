<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQuery } from '@tanstack/vue-query'
import DOMPurify from 'dompurify'
import { getDocument } from '../api/document'
import { getFileUrl } from '../api/file'
import { formatDate, formatFileSize, DATE_LONG } from '../utils/formatters'
import { displayName } from '../utils/fileName'
import Skeleton from 'primevue/skeleton'
import ErrorState from '../components/ErrorState.vue'
import FilePreviewDialog, { type PreviewFile } from '../components/FilePreviewDialog.vue'
import { useBrand } from '../composables/useThemeBranding'

// Public, unauthenticated read-only view of a shared document. Reachable via the
// share link built by buildShareUrl(): #/share/:documentId/:shareId. Every
// backend read threads ?share=<shareId> so the anonymous principal passes the
// document's SHARE ACL.
const props = defineProps<{ documentId: string; shareId: string }>()
const { t } = useI18n()

// #256: the footer is the ONLY brand surface an external recipient of a share link ever
// sees, so a renamed instance must not keep advertising the product name to people outside
// the organisation. Reads the SAME public theme query (GET /api/theme is @apiPermission
// none) that App.vue already issues on this route, so an anonymous visitor resolves the
// instance name from the existing cache entry — no extra request, and nothing authenticated
// is introduced onto a page that must work logged-out.
const { brandName } = useBrand()

// A link can expire or be revoked while its page is still in the tab, so every visit asks the server again
// and nothing from an earlier visit is shown before it has answered: no freshness window, no kept entry.
const {
  data: doc,
  isFetchedAfterMount,
  error,
  refetch,
} = useQuery({
  queryKey: computed(() => ['share', props.documentId, props.shareId]),
  queryFn: () => getDocument(props.documentId, true, props.shareId).then((r) => r.data),
  retry: false,
  staleTime: 0,
  gcTime: 0,
  refetchOnMount: 'always',
})
const loading = computed(() => !isFetchedAfterMount.value)

const sanitizedDescription = computed(() =>
  doc.value?.description ? DOMPurify.sanitize(doc.value.description) : '',
)

function fileUrl(fileId: string, size?: 'web', rotation?: number) {
  return getFileUrl(fileId, size, props.shareId, rotation)
}

// Safe in-app preview (#144): clicking a card opens the file in the shared preview dialog
// rather than navigating to the original file URL, which the backend serves as an
// attachment (opening it would just trigger a download). The dialog threads the share
// credential so an anonymous visitor's reads stay authorized.
const previewVisible = ref(false)
const previewFile = ref<PreviewFile | null>(null)
function openPreview(file: PreviewFile) {
  previewFile.value = { id: file.id, name: file.name, mimetype: file.mimetype, rotation: file.rotation }
  previewVisible.value = true
}

function isImage(mime: string) {
  return mime.startsWith('image/')
}

function fileIcon(mime: string) {
  if (mime.startsWith('image/')) return 'pi pi-image'
  if (mime === 'application/pdf') return 'pi pi-file-pdf'
  return 'pi pi-file'
}
</script>

<template>
  <div class="share-page">
    <div class="share-card">
      <div v-if="loading" class="share-loading">
        <Skeleton width="60%" height="2rem" class="mb-2" />
        <Skeleton width="30%" height="1rem" class="mb-4" />
        <Skeleton height="16rem" />
      </div>

      <ErrorState v-else-if="error || !doc" :message="t('ui.share.view.not_found')" @retry="refetch()" />

      <template v-else>
        <header class="share-header">
          <h1>{{ doc.title }}</h1>
          <p class="share-meta">
            {{ formatDate(doc.create_date, DATE_LONG) }}
            <span v-if="doc.file_count"> · {{ t('ui.n_files', doc.file_count) }}</span>
          </p>
        </header>

        <div v-if="sanitizedDescription" class="share-description" v-html="sanitizedDescription" />

        <!-- Anonymous share is read-only and grid-only: every file is a card that opens an
             in-app preview (image raster or a type icon). No list toggle, no edit controls.
             The card is a button, not a link to the original file URL — that URL downloads
             (#144); Download lives inside the preview dialog. -->
        <div v-if="doc.files?.length" class="share-file-grid">
          <button
            v-for="file in doc.files"
            :key="file.id"
            type="button"
            class="share-file-card"
            :aria-label="t('ui.file_view.open_file', { name: displayName(file.name, t) })"
            @click="openPreview(file)"
          >
            <div class="share-file-stage">
              <img
                v-if="isImage(file.mimetype)"
                :src="fileUrl(file.id, 'web', file.rotation)"
                :alt="displayName(file.name, t)"
                loading="lazy"
              />
              <i v-else :class="fileIcon(file.mimetype)" aria-hidden="true" />
            </div>
            <div class="share-file-label">
              <span class="share-file-name">{{ displayName(file.name, t) }}</span>
              <span class="share-file-size">{{ formatFileSize(file.size) }}</span>
            </div>
          </button>
        </div>

        <FilePreviewDialog v-model:visible="previewVisible" :file="previewFile" :share-id="shareId" />

        <p class="share-footer">{{ t('ui.share.view.footer', { brand: brandName }) }}</p>
      </template>
    </div>
  </div>
</template>

<style scoped>
.share-page {
  min-height: 100vh;
  display: flex;
  justify-content: center;
  padding: 2rem 1rem;
  background: var(--p-content-hover-background, #f4f4f5);
}

.share-card {
  width: 100%;
  max-width: 820px;
  background: var(--p-content-background);
  border: 1px solid var(--p-content-border-color);
  border-radius: 12px;
  padding: 2rem;
}

.share-loading {
  padding: 1rem 0;
}

.share-header h1 {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 600;
  line-height: 1.3;
}

.share-meta {
  margin: 0.3rem 0 0;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}

.share-description {
  margin: 1.5rem 0;
  line-height: 1.6;
  color: var(--p-text-color);
}
/* Read-only description prose: sanitized to plain <ol>/<ul>; pin native markers
   and indent so lists show numbers / bullets exactly once, never clipped (#70). */
.share-description :deep(ol) { list-style: decimal outside; padding-left: 1.5em; }
.share-description :deep(ul) { list-style: disc outside; padding-left: 1.5em; }

.share-file-grid {
  margin-top: 1.5rem;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 1rem;
}

.share-file-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--p-content-border-radius, 6px);
  text-decoration: none;
  text-align: inherit;
  color: inherit;
  background: var(--p-content-background);
  padding: 0;
  cursor: pointer;
  font: inherit;
  transition: border-color 0.12s, box-shadow 0.12s;
}
.share-file-card:hover {
  border-color: var(--p-primary-color);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.08);
}
.share-file-stage {
  aspect-ratio: 4 / 3;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--p-content-hover-background);
  color: var(--p-text-muted-color);
  font-size: 2.5rem;
}
.share-file-stage img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.share-file-label {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.375rem 0.625rem;
  border-top: 1px solid var(--p-content-border-color);
}
.share-file-name {
  font-size: 0.8125rem;
  color: var(--p-text-color);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.share-file-size {
  font-size: 0.6875rem;
  color: var(--p-text-muted-color);
  flex-shrink: 0;
}

.share-footer {
  margin: 1.5rem 0 0;
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
  text-align: center;
}
</style>
