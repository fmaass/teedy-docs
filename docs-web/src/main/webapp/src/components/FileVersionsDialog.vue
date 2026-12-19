<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from 'primevue/usetoast'
import { useQueryClient } from '@tanstack/vue-query'
import Dialog from 'primevue/dialog'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Button from 'primevue/button'
import Skeleton from 'primevue/skeleton'
import EmptyState from './EmptyState.vue'
import ErrorState from './ErrorState.vue'
import { getFileVersions, getFileUrl, deleteFileVersion, type FileVersion } from '../api/file'
import { queryKeys } from '../api/queryKeys'
import { formatDate } from '../utils/formatters'
import { createGeneration } from '../utils/staleGuard'
import { useVersionUpload } from '../composables/useVersionUpload'
import { useConfirmDanger } from '../composables/useConfirmDanger'
import { injectDocument } from '../views/document/documentKey'
import { apiErrorMessage, apiErrorType } from '../utils/apiError'

const props = defineProps<{
  fileId: string | null
  fileName?: string
  // Writable gate: the upload-new-version footer action and the per-version delete are
  // offered only when the document is writable (a read-only viewer still sees the history).
  writable?: boolean
}>()

const visible = defineModel<boolean>('visible', { required: true })

const { t } = useI18n()
const toast = useToast()
const queryClient = useQueryClient()
const doc = injectDocument()
const { confirmDanger } = useConfirmDanger()

const versions = ref<FileVersion[]>([])
const loading = ref(false)
const error = ref(false)
// The id the list was last read through. It starts as `fileId` but moves to a surviving
// version once the dialog's own version is deleted: the deleted id would 404 on every
// later reload (retry, upload-new-version), while any live version reads the same chain.
const chainId = ref<string | null>(null)

// Generation guard against out-of-order async completion. The caller
// (DocumentViewContent) reuses ONE dialog instance, so opening file A then quickly
// file B fires load twice; A's slower response must not overwrite B's versions under
// B's title. Each run claims a generation at entry and re-checks after the await — a
// mismatch means a newer load has superseded it, so the stale run stops without
// mutating state.
const gen = createGeneration()

async function load(id: string) {
  const myGen = gen.next()
  chainId.value = id
  loading.value = true
  error.value = false
  try {
    // Newest version first for a natural history reading order.
    const list = await getFileVersions(id)
    if (!gen.isCurrent(myGen)) return
    versions.value = [...list].sort((a, b) => b.version - a.version)
  } catch {
    if (!gen.isCurrent(myGen)) return
    error.value = true
    versions.value = []
  } finally {
    // Only the newest run owns the loading flag; a superseded run must leave it
    // set so the current in-flight load still shows its spinner.
    if (gen.isCurrent(myGen)) loading.value = false
  }
}

// Load whenever the dialog opens for a file id.
watch(
  () => [visible.value, props.fileId] as const,
  ([open, id]) => {
    if (open && id) load(id)
  },
  { immediate: true },
)

function versionUrl(version: FileVersion) {
  return getFileUrl(version.id)
}

// #117.1 — "Upload new version" from the versions dialog (same wiring as the per-file
// action). The base is the CURRENT chain head (versions are sorted newest-first, so
// versions[0] is the latest), which keeps repeat uploads in one open dialog correct
// after the list refreshes. On success the version list reloads to show v(n+1).
const { input: versionInput, uploading: uploadingVersion, pick: pickNewVersion, onPicked } =
  useVersionUpload(() => {
    if (chainId.value) load(chainId.value)
  })

function onVersionPicked(event: Event) {
  const base = versions.value[0]?.id
  if (base) return onPicked(event, base)
}

// #344 — a writer may delete one version. With a single version left, deleting it is the
// ordinary file delete (file list action), which also handles the document's cover, so
// the per-row control is offered only while at least one other version would remain.
const canDeleteVersions = computed(() => !!props.writable && versions.value.length > 1)
const deletingId = ref<string | null>(null)

function confirmDeleteVersion(version: FileVersion) {
  confirmDanger({
    header: t('ui.versions.delete_confirm_title'),
    message: t('ui.versions.delete_confirm', {
      version: t('ui.versions.version_number', { n: version.version + 1 }),
    }),
    accept: () => deleteVersion(version),
  })
}

async function deleteVersion(version: FileVersion) {
  // Newest-first order makes the first survivor the version the server promotes to latest
  // when the deleted one was the latest, so the reload reads the chain the user now has.
  const survivor = versions.value.find((v) => v.id !== version.id)
  // The one dialog instance is reused across files, so by the time the DELETE answers the
  // user may have closed it or opened another file's history; captured up front so the
  // completion still refreshes the document it came from but never reloads a chain the
  // dialog no longer shows. Chain identity is the SET of its version ids: a reopen of the
  // same file can arrive through any of them (the file list names the chain by its head).
  const originIds = new Set(versions.value.map((v) => v.id))
  const originDocId = doc.value?.id
  async function refresh(liveId?: string) {
    if (originDocId) {
      // The document's file list may now serve a different version id, and the list row's
      // thumbnail follows the served version (#343).
      void queryClient.invalidateQueries({ queryKey: queryKeys.document(originDocId) })
      void queryClient.invalidateQueries({ queryKey: queryKeys.documents() })
    }
    const sameChain = chainId.value !== null && originIds.has(chainId.value)
    if (liveId && visible.value && sameChain) await load(liveId)
  }
  deletingId.value = version.id
  try {
    await deleteFileVersion(version.id)
    toast.add({ severity: 'success', summary: t('ui.versions.deleted'), life: 2000 })
    await refresh(survivor?.id)
  } catch (e) {
    // Another editor deleted the other versions since this list was read: the version that
    // was refused is the only one still live, so the list is reloaded through it.
    const lastVersion = apiErrorType(e) === 'LastVersion'
    toast.add({
      severity: 'error',
      summary: t('ui.versions.delete_failed'),
      detail: lastVersion ? t('ui.versions.delete_last_refused') : apiErrorMessage(e),
      life: lastVersion ? 6000 : 4000,
    })
    if (lastVersion) await refresh(version.id)
  } finally {
    deletingId.value = null
  }
}
</script>

<template>
  <Dialog
    v-model:visible="visible"
    modal
    :header="fileName ? t('ui.versions.title_named', { name: fileName }) : t('ui.versions.title')"
    :style="{ width: '40rem' }"
    :breakpoints="{ '640px': '95vw' }"
  >
    <div v-if="loading" class="versions-loading" role="status" :aria-label="t('ui.versions.loading')">
      <Skeleton v-for="n in 3" :key="n" height="2.25rem" class="version-row-skeleton" />
    </div>

    <ErrorState v-else-if="error" :message="t('ui.versions.load_failed')" @retry="chainId && load(chainId)" />

    <EmptyState
      v-else-if="!versions.length"
      icon="pi pi-history"
      :message="t('ui.versions.empty')"
    />

    <template v-else>
      <p class="versions-hint">{{ writable ? t('ui.versions.writable_hint') : t('ui.versions.read_only_hint') }}</p>
      <DataTable :value="versions" dataKey="id" size="small" class="versions-table">
        <Column :header="t('ui.versions.version')" style="width: 6rem">
          <template #body="{ data }">
            <span class="version-number">{{ t('ui.versions.version_number', { n: data.version + 1 }) }}</span>
          </template>
        </Column>
        <Column :header="t('ui.versions.date')">
          <template #body="{ data }">{{ formatDate(data.create_date) }}</template>
        </Column>
        <Column :header="t('ui.versions.type')">
          <template #body="{ data }">
            <span class="version-mime">{{ data.mimetype }}</span>
          </template>
        </Column>
        <Column header="" :style="{ width: canDeleteVersions ? '7rem' : '5rem' }">
          <template #body="{ data }">
            <div class="version-actions">
              <a :href="versionUrl(data)" target="_blank" rel="noopener">
                <Button
                  icon="pi pi-download"
                  text
                  rounded
                  size="small"
                  severity="secondary"
                  v-tooltip="t('ui.versions.view')"
                  :aria-label="t('ui.versions.view')"
                />
              </a>
              <Button
                v-if="canDeleteVersions"
                icon="pi pi-trash"
                text
                rounded
                size="small"
                severity="danger"
                :loading="deletingId === data.id"
                :disabled="deletingId !== null || uploadingVersion"
                v-tooltip="t('ui.versions.delete')"
                :aria-label="t('ui.versions.delete')"
                @click="confirmDeleteVersion(data)"
              />
            </div>
          </template>
        </Column>
      </DataTable>
    </template>

    <template #footer>
      <div class="versions-footer">
        <template v-if="writable && !loading && versions.length">
          <Button
            :label="t('ui.versions.upload_new')"
            icon="pi pi-upload"
            text
            :loading="uploadingVersion"
            :disabled="deletingId !== null"
            @click="pickNewVersion"
          />
          <input
            ref="versionInput"
            type="file"
            class="upload-version-input"
            hidden
            @change="onVersionPicked"
          />
        </template>
        <Button :label="t('close')" text severity="secondary" @click="visible = false" />
      </div>
    </template>
  </Dialog>
</template>

<style scoped>
.versions-loading {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.5rem 0;
}
.version-row-skeleton {
  width: 100%;
}
.versions-hint {
  margin: 0 0 0.75rem;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}
.version-number {
  font-weight: 600;
  font-size: 0.875rem;
}
.version-mime {
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}
.version-actions {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}
.versions-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  width: 100%;
}
</style>
