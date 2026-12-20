<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import {
  createDocumentType,
  deleteDocumentType,
  documentsUsingType,
  listDocumentTypes,
  updateDocumentType,
  type DocumentType,
  type DocumentTypeField,
  type DocumentTypeInput,
} from '../../api/documentType'
import { listMetadata } from '../../api/metadata'
import { queryKeys } from '../../api/queryKeys'
import { apiErrorDetail, apiErrorType } from '../../utils/apiError'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Button from 'primevue/button'
import InputText from 'primevue/inputtext'
import Select from 'primevue/select'
import Checkbox from 'primevue/checkbox'
import Dialog from 'primevue/dialog'
import Message from 'primevue/message'
import { useToast } from 'primevue/usetoast'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useLeaveGuard } from '../../composables/useLeaveGuard'
import EmptyState from '../../components/EmptyState.vue'
import ErrorState from '../../components/ErrorState.vue'
import TagIconField from '../../components/TagIconField.vue'
import TagIconMark from '../../components/TagIconMark.vue'

const { t } = useI18n()
const toast = useToast()
const { confirmDanger } = useConfirmDanger()
const queryClient = useQueryClient()

// Both read afresh on every visit: deleting a metadata definition elsewhere also takes it off every type.
const readTypes = () => listDocumentTypes().then((r) => r.data.document_types)
const types = useQuery({ queryKey: queryKeys.documentTypes(), queryFn: readTypes, staleTime: 0 })
const definitions = useQuery({
  queryKey: ['metadata'],
  queryFn: () => listMetadata().then((r) => r.data.metadata),
  staleTime: 0,
})

const loading = computed(() => types.isLoading.value || definitions.isLoading.value)
const failed = computed(() => types.isError.value || definitions.isError.value)
// A type is shown only with the names of its fields, never with their bare ids.
const rows = computed(() => (types.data.value && definitions.data.value ? types.data.value : []))
const definitionNames = computed(() => new Map((definitions.data.value ?? []).map((d) => [d.id, d.name])))
const fieldName = (id: string) => definitionNames.value.get(id) ?? id

function retry() {
  void types.refetch()
  void definitions.refetch()
}

function refresh() {
  void queryClient.invalidateQueries({ queryKey: queryKeys.documentTypes() })
  void queryClient.invalidateQueries({ queryKey: ['metadata'] })
}

// --- The editor: one dialog for a new type and for a stored one ---

interface EditorForm {
  name: string
  icon: string | null
  fields: DocumentTypeField[]
}
const empty = (): EditorForm => ({ name: '', icon: null, fields: [] })

/** Null while the editor is closed; the id is null for a type that does not exist yet. */
/** Null while the editor is closed. `opened` is a stored type as it was read when its editor opened. */
const editing = ref<{ id: string | null; opened: DocumentType | null } | null>(null)
/**
 * Set when a save found the type changed or deleted elsewhere since its editor opened: the type as it is
 * now, or undefined when it is gone.
 */
const conflict = ref<{ current?: DocumentType } | null>(null)
const form = reactive<EditorForm>(empty())
const nameTaken = ref(false)
const editorBody = useTemplateRef<HTMLElement>('editorBody')
const fieldList = useTemplateRef<HTMLElement>('fieldList')

// Copies, so that what was saved does not change along with the form.
const values = () => ({ name: form.name, icon: form.icon, fields: form.fields.map(({ id, required }) => ({ id, required })) })

const unusedDefinitions = computed(() =>
  (definitions.data.value ?? []).filter((d) => !form.fields.some((field) => field.id === d.id)),
)

function openEditor(type?: DocumentType) {
  Object.assign(form, type ? { name: type.name, icon: type.icon ?? null, fields: type.metadata.map((f) => ({ ...f })) } : empty())
  nameTaken.value = false
  leaveGuard.setSaved(values())
  conflict.value = null
  editing.value = { id: type?.id ?? null, opened: type ?? null }
}

function closeEditor() {
  editing.value = null
  conflict.value = null
  Object.assign(form, empty())
  leaveGuard.setSaved(values())
}

/** The type whose current definition is being read before its editor opens. */
const opening = ref<string | null>(null)

/**
 * Opens a stored type as the server has it now. The list may be older: another tab may have saved the
 * type since, and saving the old copy would undo that. The API reads types only as a whole list.
 */
async function editType(type: DocumentType) {
  if (opening.value) return
  opening.value = type.id
  try {
    // A request of its own: a list read already under way may have been answered before that change.
    const rows = await readTypes()
    queryClient.setQueryData(queryKeys.documentTypes(), rows)
    // The answer replaces nothing that came up meanwhile.
    if (editing.value || confirming.value) return
    const current = rows.find((row) => row.id === type.id)
    if (current) openEditor(current)
    else toast.add({ severity: 'warn', summary: t('ui.document_types.gone'), life: 5000 })
  } catch (error) {
    toast.add({ severity: 'error', summary: t('ui.document_types.failed_open'), detail: apiErrorDetail(error), life: 5000 })
  } finally {
    opening.value = null
  }
}

async function requestClose() {
  if (saveMutation.isPending.value || leaveGuard.isAsking()) return
  if (await leaveGuard.confirmLeave()) closeEditor()
}

watch(
  () => form.name,
  () => (nameTaken.value = false),
)

/** What the add-field list shows as chosen; it goes back to empty once the field is in the list. */
const fieldToAdd = ref<string | null>(null)

async function addField(id: string | null) {
  fieldToAdd.value = id
  if (id) form.fields.push({ id, required: false })
  // Emptied in a later tick, so the list sees the change; otherwise it would go on showing a field
  // that is no longer among its options and show it again once that field is removed.
  await nextTick()
  fieldToAdd.value = null
}

const fieldRow = (id: string) =>
  Array.from(fieldList.value?.querySelectorAll<HTMLElement>('[data-field-id]') ?? []).find((row) => row.dataset.fieldId === id)

async function move(index: number, by: -1 | 1) {
  const fields = form.fields
  const target = index + by
  if (target < 0 || target >= fields.length) return
  ;[fields[index], fields[target]] = [fields[target], fields[index]]
  const id = fields[target].id
  await nextTick()
  // The row moves and its button with it, and a browser may drop the focus on the way. It stays with the
  // field, on the same button unless that can move it no further.
  const row = fieldRow(id)
  const button =
    row?.querySelector<HTMLElement>(`[data-move="${by < 0 ? 'up' : 'down'}"]:not(:disabled)`) ??
    row?.querySelector<HTMLElement>('[data-move]:not(:disabled)')
  button?.focus()
}

async function removeField(index: number) {
  form.fields.splice(index, 1)
  await nextTick()
  // The button is gone with its row: the focus goes to the field that took its place, or to adding one.
  const next = form.fields[Math.min(index, form.fields.length - 1)]
  const target = next
    ? fieldRow(next.id)?.querySelector<HTMLElement>('[data-remove]')
    : editorBody.value?.querySelector<HTMLElement>('#document-type-add-field')
  target?.focus()
}

/** Whether two reads of a type agree on everything the editor would save, and on the position. */
function sameDefinition(a: DocumentType, b: DocumentType): boolean {
  return (
    a.name === b.name &&
    (a.icon ?? null) === (b.icon ?? null) &&
    a.order === b.order &&
    a.metadata.length === b.metadata.length &&
    a.metadata.every((field, i) => field.id === b.metadata[i].id && field.required === b.metadata[i].required)
  )
}

class ChangedElsewhere extends Error {
  constructor(readonly current: DocumentType | undefined) {
    super('The document type was changed elsewhere')
  }
}

const saveMutation = useMutation({
  mutationFn: async (vars: { id: string | null; opened: DocumentType | null; input: DocumentTypeInput }) => {
    if (!vars.id || !vars.opened) return createDocumentType(vars.input)
    // An update replaces the whole definition, so it must not go out over a change saved elsewhere since
    // the editor opened. The server has no version to check this against; it is read again just before.
    // Two saves at the very same moment can still overwrite each other.
    const current = (await readTypes()).find((row) => row.id === vars.id)
    if (!current || !sameDefinition(current, vars.opened)) throw new ChangedElsewhere(current)
    return updateDocumentType(vars.id, vars.input)
  },
  onSuccess: ({ data }, { id, input }) => {
    // The list shows what was saved at once. Waiting for the refresh would leave the old definition in
    // the list meanwhile, or for good if the refresh fails, and opening it again would save it back.
    const saved = { name: input.name, icon: input.icon ?? undefined, metadata: input.metadata }
    queryClient.setQueryData<DocumentType[]>(queryKeys.documentTypes(), (rows) =>
      rows &&
      (id
        ? rows.map((row) => (row.id === id ? { ...row, ...saved } : row))
        : [...rows, { id: data.id, order: Math.max(-1, ...rows.map((row) => row.order)) + 1, ...saved }]),
    )
    void queryClient.invalidateQueries({ queryKey: queryKeys.documentTypes() })
    toast.add({ severity: 'success', summary: t('ui.document_types.saved'), life: 3000 })
    closeEditor()
  },
  onError: (error: unknown) => {
    if (error instanceof ChangedElsewhere) {
      conflict.value = { current: error.current }
      refresh()
      return
    }
    if (apiErrorType(error) === 'AlreadyExistingDocumentType') {
      nameTaken.value = true
      return
    }
    toast.add({ severity: 'error', summary: t('ui.document_types.failed_save'), detail: apiErrorDetail(error), life: 5000 })
    // A definition that was deleted meanwhile is the likely cause: show the lists as they are now.
    refresh()
  },
})
const saving = computed(() => saveMutation.isPending.value)

// The form takes no input while it is being saved, which also takes the focus out of it. Once the save
// has failed the focus goes back, to the name when that was the reason.
watch(
  saving,
  async (now) => {
    if (now || !editing.value) return
    const focused = document.activeElement
    if (nameTaken.value || !focused || focused === document.body || editorBody.value?.contains(focused)) {
      document.getElementById('document-type-name')?.focus()
    }
  },
  { flush: 'post' },
)

function save() {
  const name = form.name.trim()
  if (!editing.value || !name || saving.value) return
  saveMutation.mutate({ id: editing.value.id, opened: editing.value.opened, input: { name, icon: form.icon, metadata: values().fields } })
}

const leaveGuard = useLeaveGuard({ values, running: () => saveMutation.isPending.value })

// --- Deleting ---

/** The last deletion that was refused because documents use the type. */
const inUse = ref<{ name: string; count: number } | null>(null)

const deleteMutation = useMutation({
  mutationFn: async (type: DocumentType) => {
    // The question named the type as listed. Another tab may have renamed or changed it since, or given
    // its name to another type: what is deleted has to be what was asked about.
    const current = (await readTypes()).find((row) => row.id === type.id)
    if (!current || !sameDefinition(current, type)) throw new ChangedElsewhere(current)
    return deleteDocumentType(type.id)
  },
  onSuccess: () => toast.add({ severity: 'success', summary: t('ui.document_types.deleted'), life: 3000 }),
  onError: (error: unknown, type) => {
    if (error instanceof ChangedElsewhere) {
      if (error.current) confirmDelete(error.current, true)
      else toast.add({ severity: 'warn', summary: t('ui.document_types.gone'), life: 5000 })
      return
    }
    const count = documentsUsingType(error)
    if (count !== undefined) inUse.value = { name: type.name, count }
    else toast.add({ severity: 'error', summary: t('ui.document_types.failed_delete'), detail: apiErrorDetail(error), life: 5000 })
  },
  onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.documentTypes() }),
})

/** Whether the question before a deletion is on screen. */
const confirming = ref(false)

/** `changed` asks again about a type that turned out to be changed elsewhere when the deletion was confirmed. */
function confirmDelete(type: DocumentType, changed = false) {
  inUse.value = null
  confirming.value = true
  const answered = () => (confirming.value = false)
  confirmDanger({
    header: t('ui.document_types.delete_title'),
    message: t(changed ? 'ui.document_types.delete_changed' : 'ui.document_types.delete_confirm', { name: type.name }),
    accept: () => {
      answered()
      deleteMutation.mutate(type)
    },
    reject: answered,
    onHide: answered,
  })
}

/** Gives up the draft for the type as it is stored now. */
async function loadCurrent() {
  const current = conflict.value?.current
  if (!current) return
  openEditor(current)
  await nextTick()
  document.getElementById('document-type-name')?.focus()
}
</script>

<template>
  <div class="document-types-settings">
    <div class="section-header">
      <div>
        <h1>{{ t('ui.document_types.title') }}</h1>
        <p class="section-desc">{{ t('ui.document_types.description') }}</p>
      </div>
      <Button :label="t('ui.document_types.add')" icon="pi pi-plus" size="small" :disabled="opening !== null" @click="openEditor()" />
    </div>

    <Message v-if="inUse" severity="warn" closable class="in-use-message" @close="inUse = null">
      {{ t('ui.document_types.in_use', { name: inUse.name, count: inUse.count }, inUse.count) }}
    </Message>

    <DataTable :value="rows" stripedRows :loading="loading" class="document-types-table">
      <Column :header="t('ui.document_types.name')">
        <template #body="{ data }">
          <span class="type-name"><TagIconMark :icon="data.icon" />{{ data.name }}</span>
        </template>
      </Column>
      <Column :header="t('ui.document_types.fields')">
        <template #body="{ data }">
          <ol v-if="data.metadata.length" class="type-fields">
            <li v-for="field in data.metadata" :key="field.id">
              {{ field.required ? t('ui.document_types.field_required', { name: fieldName(field.id) }) : fieldName(field.id) }}
            </li>
          </ol>
          <span v-else class="no-fields">{{ t('ui.document_types.no_fields') }}</span>
        </template>
      </Column>
      <Column header="" class="actions-column">
        <template #body="{ data }">
          <div class="row-actions">
            <Button icon="pi pi-pencil" text rounded size="small" severity="secondary" :aria-label="t('ui.document_types.edit', { name: data.name })" :loading="opening === data.id" :disabled="opening !== null" @click="editType(data)" />
            <Button icon="pi pi-trash" text rounded size="small" severity="danger" :aria-label="t('ui.document_types.delete', { name: data.name })" :disabled="opening !== null" @click="confirmDelete(data)" />
          </div>
        </template>
      </Column>
      <template #empty>
        <ErrorState v-if="failed" @retry="retry" />
        <EmptyState v-else-if="!loading" icon="pi pi-clone" :message="t('ui.document_types.empty')" />
      </template>
    </DataTable>

    <Dialog
      :visible="editing !== null"
      :header="editing?.id ? t('ui.document_types.edit_title') : t('ui.document_types.add_title')"
      modal
      class="document-type-editor"
      :style="{ width: '40rem' }"
      :breakpoints="{ '640px': '95vw' }"
      @update:visible="(open: boolean) => !open && requestClose()"
    >
      <div ref="editorBody" class="editor-body" :inert="saving">
        <Message v-if="conflict" severity="warn" class="conflict-message">
          <template v-if="conflict.current">
            <p class="conflict-text">{{ t('ui.document_types.changed_elsewhere') }}</p>
            <Button :label="t('ui.document_types.load_current')" icon="pi pi-refresh" size="small" severity="secondary" @click="loadCurrent" />
          </template>
          <template v-else>{{ t('ui.document_types.gone') }}</template>
        </Message>
        <div class="form-field">
          <label for="document-type-name">{{ t('ui.document_types.name') }}</label>
          <InputText
            id="document-type-name"
            v-model="form.name"
            maxlength="50"
            autocomplete="off"
            :invalid="nameTaken"
            :aria-invalid="nameTaken ? 'true' : undefined"
            :aria-describedby="nameTaken ? 'document-type-name-error' : undefined"
            @keydown.enter.prevent="save"
          />
          <Message v-if="nameTaken" id="document-type-name-error" severity="error" size="small" variant="simple">
            {{ t('ui.document_types.name_taken') }}
          </Message>
        </div>

        <TagIconField :icon="form.icon" id-prefix="document-type" @update:icon="form.icon = $event" />

        <div class="form-field">
          <span id="document-type-fields-label" class="field-label">{{ t('ui.document_types.fields') }}</span>
          <ol v-if="form.fields.length" ref="fieldList" class="field-rows" aria-labelledby="document-type-fields-label">
            <li v-for="(field, index) in form.fields" :key="field.id" :data-field-id="field.id" class="field-row">
              <span :id="`document-type-field-${field.id}`" class="field-name">{{ fieldName(field.id) }}</span>
              <span class="field-required">
                <Checkbox v-model="field.required" binary :inputId="`document-type-required-${field.id}`" />
                <label :for="`document-type-required-${field.id}`">
                  {{ t('ui.document_types.required') }}<span class="p-hidden-accessible">, {{ fieldName(field.id) }}</span>
                </label>
              </span>
              <span class="field-actions">
                <Button icon="pi pi-arrow-up" text rounded size="small" severity="secondary" data-move="up" :disabled="index === 0" :aria-label="t('ui.document_types.move_up', { name: fieldName(field.id) })" @click="move(index, -1)" />
                <Button icon="pi pi-arrow-down" text rounded size="small" severity="secondary" data-move="down" :disabled="index === form.fields.length - 1" :aria-label="t('ui.document_types.move_down', { name: fieldName(field.id) })" @click="move(index, 1)" />
                <Button icon="pi pi-times" text rounded size="small" severity="secondary" data-remove :aria-label="t('ui.document_types.remove_field', { name: fieldName(field.id) })" @click="removeField(index)" />
              </span>
            </li>
          </ol>
          <p v-if="!definitions.data.value?.length" class="field-hint">{{ t('ui.document_types.no_definitions') }}</p>
          <Select
            v-else
            :modelValue="fieldToAdd"
            :options="unusedDefinitions"
            optionLabel="name"
            optionValue="id"
            inputId="document-type-add-field"
            :placeholder="t('ui.document_types.add_field')"
            :ariaLabel="t('ui.document_types.add_field')"
            :disabled="!unusedDefinitions.length"
            class="add-field"
            @update:modelValue="addField"
          />
        </div>
      </div>
      <template #footer>
        <Button :label="t('cancel')" severity="secondary" text :disabled="saving" @click="requestClose" />
        <Button :label="t('save')" icon="pi pi-check" :loading="saving" :disabled="!form.name.trim()" @click="save" />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.document-types-settings {
  max-width: 760px;
}
.section-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: var(--teedy-space-md);
  margin-bottom: var(--teedy-space-lg);
}
.section-header h1 {
  margin: 0;
  font-size: var(--teedy-font-size-lg);
  font-weight: 600;
}
.section-desc {
  margin: var(--teedy-space-xs) 0 0;
  font-size: var(--teedy-font-size-sm);
  color: var(--p-text-muted-color);
}
.conflict-text {
  margin: 0 0 var(--teedy-space-sm);
}
.in-use-message {
  margin-bottom: var(--teedy-space-md);
}
.type-name {
  font-weight: 500;
}
.type-fields {
  margin: 0;
  padding-left: var(--teedy-space-lg);
}
.no-fields,
.field-hint {
  color: var(--p-text-muted-color);
  font-size: var(--teedy-font-size-sm);
}
.row-actions {
  display: flex;
  gap: var(--teedy-space-xs);
}
.editor-body {
  display: flex;
  flex-direction: column;
  gap: var(--teedy-space-lg);
}
.form-field {
  display: flex;
  flex-direction: column;
  gap: var(--teedy-space-sm);
}
.form-field > label,
.field-label {
  font-size: var(--teedy-font-size-sm);
  font-weight: 500;
}
.field-hint {
  margin: 0;
}
.field-rows {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--teedy-radius-sm);
}
/* On a phone the name takes a line of its own and the controls wrap below it. */
.field-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--teedy-space-xs) var(--teedy-space-md);
  padding: var(--teedy-space-xs) var(--teedy-space-sm);
}
.field-row + .field-row {
  border-top: 1px solid var(--p-content-border-color);
}
.field-name {
  flex: 1 1 10rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.field-required {
  display: inline-flex;
  align-items: center;
  gap: var(--teedy-space-sm);
  font-size: var(--teedy-font-size-sm);
}
.field-actions {
  display: inline-flex;
}
.add-field {
  width: 100%;
}
</style>
