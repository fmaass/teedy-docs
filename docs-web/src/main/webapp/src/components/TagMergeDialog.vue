<script setup lang="ts">
/**
 * Merging the tags selected in the management tree into one (TEEDY-125).
 *
 * Preview first, merge only on the confirm button: the merge deletes every tag but the one
 * merged into, so the dialog names how many documents each of them carries before anything
 * happens. The preview is the server's dry run over the very request the confirm sends, and the
 * confirm is only offered for the target that was previewed — changing the target drops the
 * preview, so what is confirmed is always what was shown.
 *
 * Mounted on demand (the tree renders it under a `v-if`), so each opening starts from the first
 * selected tag as the target and previews it once.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import Button from 'primevue/button'
import Dialog from 'primevue/dialog'
import InputText from 'primevue/inputtext'
import RadioButton from 'primevue/radiobutton'
import { mergeTags, type TagMergeReport, type TagMergeTarget } from '../api/tag'
import { apiErrorMessage } from '../utils/apiError'

const { t } = useI18n()

const props = defineProps<{
  /**
   * The selection, two or more tags. Any of them can be the target; the rest are merged away.
   * `path` is what the dialog shows: nothing keeps tag names unique, not even under one parent,
   * so the path is the closest a name gets to telling tags apart and only the id decides.
   */
  tags: { id: string; name: string; path: string }[]
}>()

const emit = defineEmits<{
  close: []
  /** Emitted after a real merge, so the tree can refetch what changed. */
  merged: [report: TagMergeReport]
}>()

/** The radio value meaning "merge into a new tag" — never a tag id, which is a UUID. */
const NEW_TARGET = 'new'

const visible = ref(true)
const choice = ref<string>(props.tags[0]?.id ?? NEW_TARGET)
const newName = ref('')
const loading = ref(false)
const running = ref(false)
const error = ref<string | null>(null)
const preview = ref<TagMergeReport | null>(null)
/** The request the preview above answered, so a changed target cannot be confirmed unseen. */
const previewedKey = ref<string | null>(null)
const result = ref<TagMergeReport | null>(null)
/**
 * The target as named when the merge answered: the tree drops its selection on `merged`, which
 * empties `tags` under the open result, and a nested tag would lose its path to its bare name.
 */
const resultTarget = ref('')

const target = computed<TagMergeTarget>(() =>
  choice.value === NEW_TARGET ? { name: newName.value.trim() } : { id: choice.value },
)
const sourceIds = computed(() =>
  props.tags.filter((tag) => tag.id !== choice.value).map((tag) => tag.id),
)
const requestKey = computed(() =>
  choice.value === NEW_TARGET ? `name:${newName.value.trim()}` : `id:${choice.value}`,
)
const previewCurrent = computed(() => !!preview.value && previewedKey.value === requestKey.value)
/** A selected tag as the dialog names it; a tag outside the selection keeps the server's name. */
function shownName(tag: { id?: string; name: string }): string {
  return props.tags.find((selected) => selected.id === tag.id)?.path || tag.name
}

const hasTarget = computed(() => choice.value !== NEW_TARGET || !!newName.value.trim())
const canPreview = computed(() => !loading.value && !running.value && hasTarget.value)

/**
 * Counts the previews sent. Answers arrive in any order, and only the latest request speaks for
 * the target chosen now; an older answer or refusal is about a target no longer offered.
 */
let previewSeq = 0
/** The request the preview in flight was sent for, so asking for it again sends nothing new. */
let loadingKey: string | null = null

async function load() {
  if (running.value || !hasTarget.value) return
  const key = requestKey.value
  if (loading.value && loadingKey === key) return
  const seq = ++previewSeq
  loadingKey = key
  loading.value = true
  error.value = null
  try {
    const { data } = await mergeTags(sourceIds.value, target.value, true)
    if (seq !== previewSeq) return
    preview.value = data
    previewedKey.value = key
  } catch (e) {
    if (seq !== previewSeq) return
    preview.value = null
    error.value = apiErrorMessage(e) ?? t('ui.tag_merge.failed')
  } finally {
    if (seq === previewSeq) loading.value = false
  }
}

/** Drops whatever was shown or asked for the target before, so nothing of it can be confirmed. */
function forgetPreview() {
  previewSeq++
  loading.value = false
  preview.value = null
  previewedKey.value = null
  error.value = null
}

async function run() {
  // A double-click reaches here twice before the re-render disables the button, and a refresh of
  // the preview may still change what would be confirmed; only the first click on a settled,
  // current preview may send the merge.
  if (running.value || loading.value || result.value || !previewCurrent.value) return
  running.value = true
  error.value = null
  try {
    const { data } = await mergeTags(sourceIds.value, target.value, false)
    resultTarget.value = shownName(data.target)
    result.value = data
    emit('merged', data)
  } catch (e) {
    error.value = apiErrorMessage(e) ?? t('ui.tag_merge.failed')
  } finally {
    running.value = false
  }
}

// Watching the request rather than the radio: editing a new tag's name changes the target just as
// much. An existing tag as target previews at once; a new one waits until its name is asked for.
// Run on every change, not once per render: batched, an edit and its undo inside one tick look like
// no change and revive the old preview, and an edit followed by its Enter in the same tick would be
// seen only after that Enter, dropping the very preview it asked for.
watch(
  requestKey,
  () => {
    forgetPreview()
    if (choice.value !== NEW_TARGET) void load()
  },
  { flush: 'sync' },
)

function close() {
  // The merge cannot be called back once sent, and only a mounted dialog can hand its result to
  // the tree; every way out waits for the answer. The dialog's visibility is bound one way and its
  // own close requests land here, so none of them can hide it past this check.
  if (running.value) return
  visible.value = false
  emit('close')
}

onMounted(load)
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :header="t('ui.tag_merge.header')"
    class="tag-merge-dialog"
    :style="{ width: '34rem', maxWidth: '95vw' }"
    :closable="!running"
    :close-on-escape="!running"
    @update:visible="(value: boolean) => { if (!value) close() }"
  >
    <p v-if="result" class="merge-result">
      {{ t('ui.tag_merge.result', { target: resultTarget, documents: result.documentCount }) }}
    </p>

    <template v-else>
      <p class="merge-intro">{{ t('ui.tag_merge.intro') }}</p>
      <!-- Said before the confirm because none of it can be seen coming or taken back: the sources
           are deleted, the access policy is the UNION of the tags' ACLs (which widens who can see
           the documents of every tag merged in, later ones too), and their rules move along. The
           counts come from what the caller may read, yet every document carrying a merged tag is
           re-tagged, so the dialog says what its numbers leave out. -->
      <div class="merge-warnings">
        <p class="merge-irreversible">{{ t('ui.tag_merge.irreversible') }}</p>
        <p class="merge-access">{{ t('ui.tag_merge.access') }}</p>
        <p class="merge-rules">{{ t('ui.tag_merge.rules') }}</p>
        <p class="merge-visibility">{{ t('ui.tag_merge.visibility') }}</p>
      </div>

      <fieldset class="merge-targets">
        <legend class="merge-legend">{{ t('ui.tag_merge.target_label') }}</legend>
        <div v-for="tag in tags" :key="tag.id" class="merge-target-option">
          <RadioButton
            v-model="choice"
            :inputId="`merge-target-${tag.id}`"
            name="merge-target"
            :value="tag.id"
            :disabled="running"
          />
          <label :for="`merge-target-${tag.id}`">{{ tag.path }}</label>
        </div>
        <div class="merge-target-option">
          <RadioButton
            v-model="choice"
            inputId="merge-target-new"
            name="merge-target"
            :value="NEW_TARGET"
            :disabled="running"
          />
          <label for="merge-target-new">{{ t('ui.tag_merge.new_target') }}</label>
        </div>
        <InputText
          v-if="choice === NEW_TARGET"
          v-model="newName"
          class="merge-new-name"
          :placeholder="t('ui.tag_merge.new_name_placeholder')"
          :aria-label="t('ui.tag_merge.new_name_placeholder')"
          maxlength="36"
          :disabled="running"
          @keydown.enter.prevent="load"
        />
      </fieldset>

      <p v-if="error" class="merge-error" role="alert">{{ error }}</p>
      <p v-if="loading" class="merge-loading">{{ t('ui.tag_merge.loading') }}</p>
      <p v-if="running" class="merge-running" role="status">{{ t('ui.tag_merge.running') }}</p>

      <!-- While the same request is previewed again its answer may differ, so the counts are not
           shown as current until it is in. -->
      <template v-if="previewCurrent && preview && !loading">
        <!-- A new target has no documents of its own, so only an existing one is counted here. -->
        <p v-if="preview.target.id" class="merge-target-count">
          {{
            t('ui.tag_merge.target_documents', {
              target: shownName(preview.target),
              count: preview.target.documentCount,
            })
          }}
        </p>
        <ul class="merge-sources">
          <li v-for="source in preview.sources" :key="source.id" class="merge-source">
            <span class="merge-source-name">{{ shownName(source) }}</span>
            <span class="merge-source-count">{{ t('ui.tag_merge.documents', { count: source.documentCount }) }}</span>
          </li>
        </ul>
        <p class="merge-summary">
          {{ t('ui.tag_merge.summary', { target: shownName(preview.target), documents: preview.documentCount }) }}
        </p>
      </template>
    </template>

    <template #footer>
      <Button
        class="merge-close-btn"
        :label="result ? t('close') : t('cancel')"
        severity="secondary"
        text
        :disabled="running"
        @click="close"
      />
      <Button
        v-if="!result && !previewCurrent"
        class="merge-preview-btn"
        :label="t('ui.tag_merge.preview')"
        severity="secondary"
        outlined
        :disabled="!canPreview"
        :loading="loading"
        @click="load"
      />
      <Button
        v-if="!result && previewCurrent"
        class="merge-confirm-btn"
        :label="t('ui.tag_merge.confirm', { count: sourceIds.length })"
        severity="danger"
        :disabled="running || loading"
        :loading="running"
        @click="run"
      />
    </template>
  </Dialog>
</template>

<style scoped>
.merge-intro,
.merge-warnings p,
.merge-target-count,
.merge-running,
.merge-summary,
.merge-result,
.merge-error,
.merge-loading {
  margin: 0 0 0.75rem;
}

.merge-intro,
.merge-target-count,
.merge-running,
.merge-loading {
  color: var(--p-text-muted-color);
  font-size: 0.875rem;
}

.merge-error {
  color: var(--p-red-500);
}

.merge-warnings {
  margin: 0 0 0.75rem;
  padding: 0.5rem 0.75rem;
  border-left: 3px solid var(--p-orange-500);
  font-size: 0.875rem;
}

.merge-warnings p:last-child {
  margin-bottom: 0;
}

.merge-targets {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin: 0 0 0.75rem;
  padding: 0;
  border: 0;
}

.merge-legend {
  font-weight: 600;
  margin-bottom: 0.25rem;
}

.merge-target-option {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.merge-new-name {
  width: 100%;
}

.merge-sources {
  margin: 0 0 0.75rem;
  padding: 0;
  list-style: none;
  max-height: 16rem;
  overflow-y: auto;
}

.merge-source {
  display: flex;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.375rem 0;
  border-bottom: 1px solid var(--p-content-border-color);
  font-size: 0.875rem;
}

.merge-source-name {
  font-weight: 600;
}

.merge-source-count {
  color: var(--p-text-muted-color);
}
</style>
