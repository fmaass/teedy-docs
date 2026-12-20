<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed, nextTick, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useQueryClient } from '@tanstack/vue-query'
import { getDocument, createDocument, updateDocument, importEml, listDocuments } from '../../api/document'
import { uploadFile, deleteFile } from '../../api/file'
import { listMetadata, type MetadataDefinition } from '../../api/metadata'
import { getVocabulary } from '../../api/vocabulary'
import { buildMetadataParams, shouldResetMetadata, type MetadataValue } from '../../utils/metadataSerialize'
import { tagsToSend } from '../../utils/tagsReset'
import { useTagFilterStore } from '../../stores/tagFilter'
import { languageOptions } from '../../constants/languages'
import { getAppInfo } from '../../api/app'
import { queryKeys, tagCountKeys } from '../../api/queryKeys'
import { formatFileSize } from '../../utils/formatters'
import { displayName } from '../../utils/fileName'
import InputText from 'primevue/inputtext'
import AutoComplete from 'primevue/autocomplete'
import Select from 'primevue/select'
import DatePicker from 'primevue/datepicker'
import InputNumber, { type InputNumberInputEvent } from 'primevue/inputnumber'
import ToggleSwitch from 'primevue/toggleswitch'
import FileUpload, { type FileUploadSelectEvent, type FileUploadRemoveEvent } from 'primevue/fileupload'
import Button from 'primevue/button'
import Card from 'primevue/card'
import CameraCaptureButton from '../../components/CameraCaptureButton.vue'
import UploadProgressList from '../../components/UploadProgressList.vue'
import TagPicker from '../../components/TagPicker.vue'
import TagCreatePanel from '../../components/TagCreatePanel.vue'
import type { Tag } from '../../api/tag'
import RichDescriptionEditor from '../../components/RichDescriptionEditor.vue'
import FilePreviewDialog, { type PreviewFile } from '../../components/FilePreviewDialog.vue'
import { useToast } from 'primevue/usetoast'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useLeaveGuard } from '../../composables/useLeaveGuard'
import { isLeavingDocument } from '../../documentReplacement'
import { isSessionExpired } from '../../leaveQuestions'

const props = defineProps<{ id?: string }>()
const router = useRouter()
const toast = useToast()
const { confirmDanger } = useConfirmDanger()
const tagFilter = useTagFilterStore()
const queryClient = useQueryClient()
const { t } = useI18n()
const isEdit = computed(() => !!props.id)

function defaultForm() {
  return {
    title: '',
    description: '',
    subject: '',
    identifier: '',
    publisher: '',
    format: '',
    source: '',
    type: '',
    coverage: '',
    rights: '',
    language: 'eng',
    create_date: new Date() as Date | null,
    tags: [] as string[],
  }
}
type DocumentForm = ReturnType<typeof defaultForm>

const form = ref(defaultForm())

// #295: propose existing document titles while one is typed — restored from the AngularJS
// app's `getTitleTypeahead`, which the Vue rewrite dropped. Same request shape as before (the
// five best matches, title-sorted ascending), so a document already filed is proposed before
// its title is typed a second time. Choosing a proposal fills the title and nothing else.
const titleSuggestions = ref<string[]>([])
// Generation counter over the searches, plus the field's own focus state. Both guard the same
// hazard the "move to document" picker documents: the AutoComplete opens its overlay whenever
// its suggestions change, focused or not — so a response for an abandoned prefix would re-show
// a stale dropdown, and one arriving after the user moved on to the description would drop a
// dropdown on top of the field being typed into. Only the newest search, on a still-focused
// field, may publish.
let titleSearchSeq = 0
const titleFieldFocused = ref(false)

async function completeTitleSearch(event: { query: string }) {
  const seq = ++titleSearchSeq
  const query = event.query.trim()
  if (!query) {
    titleSuggestions.value = []
    return
  }
  try {
    const { data } = await listDocuments({ search: query, limit: 5, sort_column: 1, asc: true })
    if (seq !== titleSearchSeq || !titleFieldFocused.value) return
    // Distinct titles only: several documents may legitimately share a title, and the
    // proposal is the title itself — a repeated row would just be noise (the old
    // controller deduped identically).
    titleSuggestions.value = [...new Set(data.documents.map((d) => d.title).filter(Boolean))]
  } catch {
    if (seq === titleSearchSeq) titleSuggestions.value = []
  }
}

interface AttachedFile {
  id: string
  // Serialized nullable by the backend (JsonUtil.nullable): a legacy/inbox file can have no name.
  name: string | null
  mimetype: string
  size: number
}

const loading = ref(false)
const showAdvanced = ref(false)
const existingFiles = ref<AttachedFile[]>([])
const pendingFiles = ref<File[]>([])

// Safe in-app preview (#144): clicking an existing file's name opens the shared preview
// dialog instead of navigating to the original file URL, which the backend serves as an
// attachment (opening it would just trigger a download).
const previewVisible = ref(false)
const previewFile = ref<PreviewFile | null>(null)
function openPreview(file: AttachedFile) {
  previewFile.value = { id: file.id, name: file.name, mimetype: file.mimetype }
  previewVisible.value = true
}
// CREATE-mode retry guard: once createDocument() succeeds we remember the new id, so
// a subsequent Save (after a file-upload failure) updates that document instead of
// creating a second one. uploadedFiles remembers which files of the queue already landed,
// so a retry sends only the others, whatever was added or removed in between.
const createdId = ref<string | null>(null)
const uploadedFiles = ref(new Set<File>())
const filesLeft = computed(() => pendingFiles.value.filter((file) => !uploadedFiles.value.has(file)))
// Per-file upload progress (0..100), keyed by array index into pendingFiles,
// populated only while an upload is in flight so the ProgressBar shows real bytes.
const uploadProgress = ref<Record<number, number>>({})
const uploadingFiles = ref(false)
const loadedRelations = ref<Array<{ id: string }>>([])
// The tags the form started from, as loaded or last saved. After a save in this form the document may
// have more: a stored file can make the server assign some, and the form is not told.
let knownTags: string[] = []
let savedHere = false

// Custom metadata: field definitions (admin-configured) and per-field values keyed
// by definition id. Values are typed for their input; serialized on save.
const metadataDefinitions = ref<MetadataDefinition[]>([])
const metadataValues = ref<Record<string, MetadataValue>>({})
// Ids of BOOLEAN fields that carry an explicit value — either already set on the
// document or toggled by the user. Unset booleans stay out of this set so they are
// omitted from the save rather than coerced to an explicit "false".
const metadataSetIds = ref<Set<string>>(new Set())
// Does the STORED document have ANY set custom-metadata value? Captured at hydration and
// after each save, and NOT mutated by user edits, so a save that
// emits zero metadata params can tell a genuine clear-the-last-value ("send
// metadata_reset=true") apart from a document that simply never had metadata.
const metadataHadValuesAtLoad = ref(false)
// A number field hands its value over only when it loses the focus, and browser back can come first.
const typedNumbers = ref<Record<string, MetadataValue>>({})

function onNumberInput(id: string, event: InputNumberInputEvent) {
  typedNumbers.value[id] = event.value ?? null
}
function onNumberCommitted(id: string) {
  delete typedNumbers.value[id]
}

// Vocabulary option cache keyed by vocabulary name. Each entry is the list of
// selectable values for that vocabulary, loaded on demand and shared by the Dublin
// Core trio selects (type/coverage/rights) and any VOCABULARY custom-metadata field.
const vocabularyOptions = ref<Record<string, string[]>>({})

function loadVocabulary(name: string) {
  if (!name || vocabularyOptions.value[name] !== undefined) return
  // Mark as loading (empty list) so we do not fire the request twice.
  vocabularyOptions.value[name] = []
  getVocabulary(name)
    .then(({ data }) => {
      vocabularyOptions.value[name] = (data.entries ?? []).map((e) => e.value)
    })
    .catch(() => {
      // Leave an empty option list on failure; the Select simply shows no options.
    })
}

function vocabularyOptionsFor(name?: string): string[] {
  if (!name) return []
  return vocabularyOptions.value[name] ?? []
}

// Load the vocabularies referenced by the current metadata definitions (VOCABULARY
// fields) plus the Dublin Core trio (type/coverage/rights, which are always selects).
function loadMetadataVocabularies() {
  loadVocabulary('type')
  loadVocabulary('coverage')
  loadVocabulary('rights')
  for (const def of metadataDefinitions.value) {
    if (def.type === 'VOCABULARY' && def.vocabulary) {
      loadVocabulary(def.vocabulary)
    }
  }
}

const fileUploadRef = ref()
const descriptionEditor = ref<InstanceType<typeof RichDescriptionEditor> | null>(null)
const importingEml = ref(false)

// --- Unsaved changes ---

// Only what the field shows counts. A date picked again loses its time of day, and a number loses the
// decimals its field does not have, neither of which the user can see or undo.
function shown(value: unknown): unknown {
  if (value instanceof Date) return [value.getFullYear(), value.getMonth() + 1, value.getDate()].join('-')
  if (typeof value === 'number') return Number(value.toFixed(6))
  return value ?? ''
}

function comparableFields(fields: Partial<DocumentForm>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).map(([field, value]) => [field, Array.isArray(value) ? [...value].sort() : shown(value)]),
  )
}

// What the fields show, a number still being typed included.
const enteredMetadata = () => ({ ...metadataValues.value, ...typedNumbers.value })

function comparableMetadata() {
  const values = enteredMetadata()
  return buildMetadataParams(metadataDefinitions.value, values, metadataSetIds.value).map(({ id }) => [
    id,
    shown(values[id]),
  ])
}

function editableValues() {
  return { ...comparableFields(form.value), metadata: comparableMetadata() }
}

// The load, a save and an import each assume that the form is theirs, so only one of them runs.
const loaded = ref(false)
const busy = computed(() => !loaded.value || loading.value || importingEml.value)

// Leaving does not recall a request that is on its way, and the navigation may still fail. A run
// therefore keeps two things apart when it is answered: what it did is recorded for as long as the form
// still shows the same document, but it goes on (to the next file, to another page) only while nobody
// has decided to leave.
let departures = 0
function startRun() {
  const form = initGen
  const departure = departures
  return {
    ownsForm: () => form === initGen,
    mayGoOn: () => departure === departures,
  }
}

// Once the form is clean, an open question is answered and that navigation goes ahead. If it is still
// open, the user is choosing where to go. Either way this page must not choose another destination.
async function goUnlessLeaving(run: ReturnType<typeof startRun>, navigate: () => unknown) {
  await nextTick()
  if (run.mayGoOn() && !leaveGuard.isAsking()) void navigate()
}

const leaveGuard = useLeaveGuard({
  values: editableValues,
  pending: () => filesLeft.value.length > 0,
  running: () => loading.value || importingEml.value,
  isSame: (field, current, saved) =>
    field === 'description' && current === descriptionEditor.value?.asRewritten(String(saved)),
  onLeave: () => departures++,
})

// What is loaded becomes the saved state, but never replaces what the user entered meanwhile.
function fillForm(loaded: Partial<DocumentForm>) {
  const untouched = Object.entries(loaded).filter(([field]) => !leaveGuard.isChanged(field))
  form.value = { ...form.value, ...Object.fromEntries(untouched) }
  leaveGuard.setSaved(comparableFields(loaded))
}

const languages = computed(() => languageOptions())

// Generation counter guarding initFromRoute against out-of-order async completion:
// on rapid add -> edit / edit -> edit navigation, a stale getDocument(oldId) (or
// /app, listMetadata) response can resolve AFTER the reset for the new target and
// repopulate the form for the wrong document. Each init run captures its generation
// at entry and re-checks after every await; a mismatch means a newer reset/init has
// superseded it, so it stops without mutating state.
let initGen = 0

// Load (edit) or seed (create) the form for the current route target. Extracted from
// onMounted because vue-router REUSES this component instance across document-add and
// document-edit routes (same component, no keep-alive) — onMounted alone would leave
// the previous target's state in place.
async function initFromRoute() {
  const gen = ++initGen
  // Read now: a tag clicked while this loads changes the filter before its navigation is agreed to.
  const filterTags = [...tagFilter.selectedTagIds]
  if (isEdit.value && props.id) {
    try {
      const { data } = await getDocument(props.id, true)
      if (gen !== initGen) return
      const storedTags = tagIdsOf(data)
      // Saving replaces the whole list, so tags chosen before the stored ones were on screen add to them.
      form.value.tags = [...new Set([...storedTags, ...form.value.tags])]
      fillForm({
        title: data.title || '',
        description: data.description || '',
        subject: data.subject || '',
        identifier: data.identifier || '',
        publisher: data.publisher || '',
        format: data.format || '',
        source: data.source || '',
        type: data.type || '',
        coverage: data.coverage || '',
        rights: data.rights || '',
        language: data.language || 'eng',
        create_date: data.create_date ? new Date(data.create_date) : new Date(),
        tags: storedTags,
      })
      knownTags = storedTags
      // OUTGOING relations only: POST /document/:id reconciles `relations` as this
      // document's outgoing set, so re-sending an incoming (source=false) relation
      // would mint a spurious reverse relation on every save.
      loadedRelations.value = (data.relations ?? []).filter((r) => r.source)
      // The document detail returns every defined field merged with this document's
      // value (value omitted when unset), so it doubles as the definition list.
      metadataDefinitions.value = (data.metadata ?? []).map((m) => ({
        id: m.id,
        name: m.name,
        type: m.type as MetadataDefinition['type'],
        vocabulary: m.vocabulary,
      }))
      loadMetadataVocabularies()
      hydrateMetadataValues(data.metadata ?? [])
      existingFiles.value = data.files || []
    } catch {
      // A stale run's failure must not toast or navigate away from the NEW target.
      // Nor may it step the history while the browser is on its way to the login page: without a
      // session this page is refused its own data, and going back would cancel that load.
      if (gen !== initGen || isLeavingDocument() || isSessionExpired()) return
      toast.add({ severity: 'error', summary: t('ui.failed_save_document'), life: 3000 })
      // Without a document there is nothing to keep an edit for, and staying on a form of defaults
      // would let a save write them over the real one.
      resetForRouteChange()
      await goUnlessLeaving(startRun(), () => router.back())
      return
    }
  } else {
    try {
      const appConfig = await queryClient.fetchQuery({ queryKey: queryKeys.app(), queryFn: () => getAppInfo() })
      if (gen !== initGen) return
      if (appConfig.default_language) {
        fillForm({ language: appConfig.default_language })
      }
    } catch { /* fall back to 'eng' */ }
    if (gen !== initGen) return

    // New document: load field definitions so the user can fill them in.
    try {
      const { data } = await listMetadata()
      if (gen !== initGen) return
      metadataDefinitions.value = data.metadata
      loadMetadataVocabularies()
      hydrateMetadataValues(data.metadata)
    } catch { /* no custom fields available */ }
    if (gen !== initGen) return

    fillForm({ tags: filterTags })
  }
  loaded.value = true
}

// Drop everything tied to the PREVIOUS route target. Critically this clears the
// create-retry state (createdId / uploadedFiles): a half-created document from an
// earlier document-add visit must never be silently updated when this reused
// instance serves a fresh create (or inherited into an edit). The pending file
// queue and loaded document state belong to the old target too.
function resetForRouteChange() {
  // Invalidate any in-flight initFromRoute immediately — even before the next init
  // run bumps the generation again.
  initGen++
  departures++
  loaded.value = false
  loading.value = false
  uploadingFiles.value = false
  importingEml.value = false
  tagPanelVisible.value = false
  form.value = defaultForm()
  createdId.value = null
  uploadedFiles.value = new Set()
  pendingFiles.value = []
  uploadProgress.value = {}
  fileUploadRef.value?.clear()
  existingFiles.value = []
  loadedRelations.value = []
  knownTags = []
  savedHere = false
  metadataDefinitions.value = []
  metadataValues.value = {}
  metadataSetIds.value = new Set()
  metadataHadValuesAtLoad.value = false
  typedNumbers.value = {}
  formKey.value++
  leaveGuard.setSaved(editableValues())
}

// For the parts that would carry something over to the next document: the editor ignores a new text while
// it has the focus, which closing the leave question gives back to it, and the tag panel may still be
// creating a tag for the previous document.
const formKey = ref(0)

onMounted(initFromRoute)
onBeforeUnmount(() => {
  initGen++
  departures++
})

// Same component instance, different target (add -> edit, edit -> add, or another
// document id): reset, then re-initialize for the new target.
watch(() => props.id, () => {
  resetForRouteChange()
  initFromRoute()
})

// Seed the value map from a definition/value list, coercing each backend value to
// the shape its input expects (DATE epoch ms -> Date, BOOLEAN -> bool, else raw).
// A field with a value on the document is recorded as "set"; an unset boolean is
// left null (and NOT recorded) so it stays out of the save until the user toggles it.
function hydrateMetadataValues(list: Array<{ id: string; type: string; value?: unknown }>) {
  const values: Record<string, MetadataValue> = {}
  const setIds = new Set<string>()
  for (const m of list) {
    if (m.value == null) {
      values[m.id] = null
    } else {
      setIds.add(m.id)
      if (m.type === 'DATE') {
        values[m.id] = new Date(Number(m.value))
      } else if (m.type === 'BOOLEAN') {
        values[m.id] = Boolean(m.value)
      } else {
        values[m.id] = m.value as MetadataValue
      }
    }
  }
  metadataValues.value = values
  metadataSetIds.value = setIds
  metadataHadValuesAtLoad.value = setIds.size > 0
  leaveGuard.setSaved({ metadata: comparableMetadata() })
}

// A user toggling a boolean makes it explicitly set (so false is submitted, not omitted).
function onBooleanToggle(id: string) {
  metadataSetIds.value.add(id)
}

function onFileSelect(event: FileUploadSelectEvent) {
  pendingFiles.value = [...event.files]
}

function onFileRemove(event: FileUploadRemoveEvent) {
  pendingFiles.value = pendingFiles.value.filter((f) => f !== event.file)
}

function onFileClear() {
  pendingFiles.value = []
}

// Camera capture: photos from CameraCaptureButton are appended to the same
// pendingFiles queue, so they upload on save exactly like picked files.
function onCameraCapture(captured: File[]) {
  if (captured.length) {
    pendingFiles.value = [...pendingFiles.value, ...captured]
  }
}

function confirmDeleteExisting(file: AttachedFile) {
  confirmDanger({
    message: t('ui.remove_file_confirm', { name: displayName(file.name, t) }),
    header: t('ui.remove_file'),
    accept: async () => {
      try {
        await deleteFile(file.id)
        existingFiles.value = existingFiles.value.filter((f) => f.id !== file.id)
        toast.add({ severity: 'success', summary: t('ui.file_removed'), life: 2000 })
      } catch {
        toast.add({ severity: 'error', summary: t('ui.failed_remove_file'), life: 3000 })
      }
    },
  })
}

// A proxy can answer with a page of its own. Read as a document without tags, it would make the next save
// remove the ones that are there.
function tagIdsOf(document: { tags?: Array<{ id: string }> }): string[] {
  if (!Array.isArray(document.tags)) throw new Error('The answer is not a document')
  return document.tags.map((tag) => tag.id)
}

// `current`: what the document has now, when that may be more than the form knows.
function setTagParams(params: URLSearchParams, chosen: string[], current = knownTags) {
  params.delete('tags')
  // Null leaves the stored tags alone, and so does an empty list on its own: removing the last one
  // needs the sentinel (as for the metadata in buildDocParams).
  const tags = tagsToSend(chosen, knownTags, current)
  tags?.forEach((tagId) => params.append('tags', tagId))
  if (tags?.length === 0) params.set('tags_reset', 'true')
  else params.delete('tags_reset')
}

function buildDocParams() {
  const params = new URLSearchParams()
  const date = form.value.create_date ?? new Date()
  const fields: Record<string, string> = {
    title: form.value.title,
    description: form.value.description,
    language: form.value.language,
    create_date: String(date.getTime()),
  }
  if (form.value.subject) fields.subject = form.value.subject
  if (form.value.identifier) fields.identifier = form.value.identifier
  if (form.value.publisher) fields.publisher = form.value.publisher
  if (form.value.format) fields.format = form.value.format
  if (form.value.source) fields.source = form.value.source
  if (form.value.type) fields.type = form.value.type
  if (form.value.coverage) fields.coverage = form.value.coverage
  if (form.value.rights) fields.rights = form.value.rights
  Object.entries(fields).forEach(([k, v]) => params.append(k, v))
  setTagParams(params, form.value.tags)
  for (const r of loadedRelations.value) params.append('relations', r.id)
  // The backend preserves relations on an omitted `relations` param, so an edit-save
  // with zero surviving outgoing relations must send the clear-all sentinel (mirrors
  // tags_reset above; a create has nothing to reset). Harmless no-op when the document
  // never had outgoing relations.
  if (isEdit.value && loadedRelations.value.length === 0) {
    params.append('relations_reset', 'true')
  }
  // Only submit fields the user actually set — an unset numeric/date field sent as a
  // blank pair makes the backend reject the whole save; an unset boolean must not
  // silently become "false".
  const metaParams = buildMetadataParams(metadataDefinitions.value, enteredMetadata(), metadataSetIds.value)
  for (const meta of metaParams) {
    params.append('metadata_id', meta.id)
    params.append('metadata_value', meta.value)
  }
  // The backend preserves metadata on an omitted set, so clearing the last set value
  // is otherwise a silent no-op. Send the clear-all sentinel ONLY on a genuine clear
  // (the document HAD values at load and now emits zero params).
  if (shouldResetMetadata(metadataHadValuesAtLoad.value, metaParams)) {
    params.append('metadata_reset', 'true')
  }
  return params
}

async function handleSubmit() {
  // Enter in a field submits as well, and a second run would create the document twice.
  if (busy.value) return
  if (!form.value.title.trim()) {
    toast.add({ severity: 'warn', summary: t('ui.title_required'), life: 2000 })
    return
  }

  const run = startRun()
  loading.value = true
  // True once the document itself is persisted this attempt (created or updated), so
  // a later file-upload failure reports "saved, files failed" rather than "not saved"
  // — and never re-creates the document on retry.
  let documentPersisted = false
  try {
    // Taken together and before anything is awaited: what is recorded as saved below has to be what was
    // sent, and whatever is entered from here on is not.
    const params = buildDocParams()
    const submitted = editableValues()
    const submittedTags = [...form.value.tags]
    const savedId = props.id ?? createdId.value
    // Read only when needed, because reading a document counts as opening it.
    if (savedHere && savedId && tagsToSend(submittedTags, knownTags, knownTags)) {
      const { data } = await getDocument(savedId, false)
      if (!run.mayGoOn()) return
      setTagParams(params, submittedTags, tagIdsOf(data))
    }
    let resultId: string

    if (isEdit.value && props.id) {
      await updateDocument(props.id, params)
      resultId = props.id
    } else if (createdId.value) {
      // A prior attempt already created this document (then a file upload failed):
      // update it instead of creating a duplicate.
      await updateDocument(createdId.value, params)
      resultId = createdId.value
    } else {
      const { data: result } = await createDocument(params)
      resultId = result.id
      if (run.ownsForm()) createdId.value = resultId
    }
    documentPersisted = true
    if (run.ownsForm()) {
      leaveGuard.setSaved(submitted)
      knownTags = submittedTags
      savedHere = true
      metadataHadValuesAtLoad.value = params.has('metadata_id')
    }
    // The document's tags are stored now, whatever the file uploads below do: every cached tag
    // count (tree, subtree, facets) is stale from this point (TEEDY-237).
    for (const key of tagCountKeys) queryClient.invalidateQueries({ queryKey: key })

    if (run.mayGoOn() && filesLeft.value.length) {
      uploadingFiles.value = true
      uploadProgress.value = {}
      const files = pendingFiles.value
      for (let i = 0; i < files.length; i++) {
        // Files that succeeded on a previous attempt are not sent again, and one that was taken out of
        // the queue meanwhile is not sent at all.
        if (!filesLeft.value.includes(files[i])) continue
        uploadProgress.value[i] = 0
        await uploadFile(resultId, files[i], (pct) => {
          if (run.ownsForm()) uploadProgress.value[i] = pct
        })
        if (run.ownsForm()) {
          uploadProgress.value[i] = 100
          uploadedFiles.value.add(files[i])
        }
        if (!run.mayGoOn()) break
      }
    }

    await queryClient.invalidateQueries({ queryKey: ['documents'] })
    await queryClient.invalidateQueries({ queryKey: ['document', resultId] })
    if (!run.mayGoOn()) return
    // A file queued while the others were on their way is still to be sent.
    if (!filesLeft.value.length) {
      pendingFiles.value = []
      uploadProgress.value = {}
      uploadedFiles.value = new Set()
      fileUploadRef.value?.clear()
    }
    loading.value = false
    uploadingFiles.value = false
    toast.add({ severity: 'success', summary: isEdit.value ? t('ui.document_updated') : t('ui.document_created'), life: 2000 })
    // createdId stays: with newer edits the user may still decide to remain here.
    await goUnlessLeaving(run, () => router.push({ name: 'document-view', params: { id: resultId } }))
  } catch {
    if (!run.mayGoOn()) return
    // Distinguish the two failure modes: the document was saved but a file upload
    // failed (retry uploads only the remaining files — no duplicate document), versus
    // the save itself failed (nothing persisted). Stay on the form either way.
    toast.add({
      severity: 'error',
      summary: documentPersisted ? t('ui.document_saved_files_failed') : t('ui.failed_save_document'),
      life: 4000,
    })
  } finally {
    if (run.ownsForm()) {
      loading.value = false
      uploadingFiles.value = false
    }
  }
}

// --- Create a tag from the tags field (#288) ---
// The picker offers a create row when what was typed matches no tag; choosing it opens the
// side panel, which creates the tag and hands it back HERE. The tag then joins the selection
// this form is already holding — the document itself is written by the user's own Save, never
// by a silent PUT from the panel, which would commit half-finished edits.
const tagPanelVisible = ref(false)
const tagPanelName = ref('')

function openTagPanel(name: string) {
  tagPanelName.value = name
  tagPanelVisible.value = true
}

function onTagCreated(tag: Tag) {
  if (!form.value.tags.includes(tag.id)) {
    form.value.tags = [...form.value.tags, tag.id]
  }
}

// --- .eml import (create mode only) ---
// The EML endpoint creates a whole document from the email itself (title, body, and
// attachments), so it is a one-shot import rather than a file added to THIS form's
// document. The user picks an .eml file; we PUT it to /document/eml and navigate to
// the created document. Kept separate from the normal file queue, whose files attach
// to the document built from the form fields above.
const emlInputRef = ref<HTMLInputElement | null>(null)

function triggerEmlPicker() {
  emlInputRef.value?.click()
}

async function onEmlSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // Reset the input so re-picking the same file fires change again.
  input.value = ''
  if (!file || busy.value) return

  // The import ends on another document, so it is a way to leave this one, and asking afterwards would
  // come too late: that document would already exist.
  const target = initGen
  if (!(await leaveGuard.confirmLeave()) || target !== initGen) return

  const run = startRun()
  const draft = JSON.stringify(editableValues())
  const queue = pendingFiles.value
  importingEml.value = true
  try {
    const { data } = await importEml(file)
    await queryClient.invalidateQueries({ queryKey: ['documents'] })
    if (!run.mayGoOn()) return
    toast.add({ severity: 'success', summary: t('ui.eml_imported'), life: 2000 })
    // The draft was given up before the import; only what was entered since then is asked about.
    if (JSON.stringify(editableValues()) === draft && pendingFiles.value === queue) {
      fileUploadRef.value?.clear()
      leaveGuard.setSaved(editableValues())
    }
    importingEml.value = false
    await goUnlessLeaving(run, () => router.push({ name: 'document-view', params: { id: data.id } }))
  } catch {
    if (!run.mayGoOn()) return
    toast.add({ severity: 'error', summary: t('ui.eml_import_failed'), life: 4000 })
  } finally {
    if (run.ownsForm()) importingEml.value = false
  }
}
</script>

<template>
  <div class="doc-edit">
    <header class="doc-edit-header">
      <h1>{{ isEdit ? t('ui.edit_document') : t('ui.new_document') }}</h1>
      <div class="doc-edit-actions">
        <Button :label="t('cancel')" severity="secondary" text @click="router.back()" />
        <Button :label="t('save')" icon="pi pi-check" :loading="loading" :disabled="busy" @click="handleSubmit" />
      </div>
    </header>

    <Card><template #content><form @submit.prevent="handleSubmit" class="doc-edit-form">
      <!-- Primary fields -->
      <div class="form-field">
        <label for="edit-title">{{ t('ui.title') }} *</label>
        <AutoComplete
          v-model="form.title"
          inputId="edit-title"
          :suggestions="titleSuggestions"
          :showEmptyMessage="false"
          fluid
          class="w-full"
          :pt="{ pcInputText: { root: { autofocus: true } } }"
          @complete="completeTitleSearch"
          @focus="titleFieldFocused = true"
          @blur="titleFieldFocused = false"
        />
      </div>

      <div class="form-field">
        <label for="edit-desc">{{ t('ui.description') }} <span class="label-hint">({{ t('ui.description_hint') }})</span></label>
        <RichDescriptionEditor :key="formKey" ref="descriptionEditor" id="edit-desc" v-model="form.description" :aria-label="t('ui.description')" />
      </div>

      <div class="form-row">
        <div class="form-field">
          <label for="edit-date">{{ t('ui.creation_date') }}</label>
          <DatePicker id="edit-date" v-model="form.create_date" dateFormat="yy-mm-dd" class="w-full" />
        </div>
        <div class="form-field">
          <label for="edit-lang">{{ t('document.language') }}</label>
          <Select
            id="edit-lang"
            v-model="form.language"
            :options="languages"
            optionLabel="label"
            optionValue="value"
            class="w-full"
          />
        </div>
      </div>

      <div class="form-field">
        <label for="edit-tags">{{ t('document.tags') }}</label>
        <TagPicker
          id="edit-tags"
          v-model="form.tags"
          :tags="tagFilter.allTags"
          :placeholder="t('document.tags')"
          :filterPlaceholder="t('ui.tag_menu.search')"
          :clearFilterLabel="t('document.search_clear')"
          :createTagLabel="(name: string) => t('ui.tag_picker.create_named', { name })"
          :viaLabel="(name: string, synonym: string) => t('ui.tag_picker.via_named', { name, synonym })"
          class="w-full"
          @create="openTagPanel"
        />
      </div>

      <!-- Advanced metadata (collapsible) -->
      <Button
        type="button"
        :icon="showAdvanced ? 'pi pi-chevron-down' : 'pi pi-chevron-right'"
        :label="t('ui.additional_metadata')"
        text
        size="small"
        class="advanced-toggle"
        @click="showAdvanced = !showAdvanced"
      />

      <div v-if="showAdvanced" class="advanced-fields">
        <div class="form-row">
          <div class="form-field">
            <label for="edit-subject">{{ t('document.subject') }}</label>
            <InputText id="edit-subject" v-model="form.subject" class="w-full" />
          </div>
          <div class="form-field">
            <label for="edit-identifier">{{ t('document.identifier') }}</label>
            <InputText id="edit-identifier" v-model="form.identifier" class="w-full" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-field">
            <label for="edit-publisher">{{ t('document.publisher') }}</label>
            <InputText id="edit-publisher" v-model="form.publisher" class="w-full" />
          </div>
          <div class="form-field">
            <label for="edit-format">{{ t('document.format') }}</label>
            <InputText id="edit-format" v-model="form.format" class="w-full" />
          </div>
        </div>
        <div class="form-row">
          <div class="form-field">
            <label for="edit-source">{{ t('document.source') }}</label>
            <InputText id="edit-source" v-model="form.source" class="w-full" />
          </div>
          <div class="form-field">
            <label for="edit-type">{{ t('document.type') }}</label>
            <Select
              id="edit-type"
              v-model="form.type"
              :options="vocabularyOptionsFor('type')"
              showClear
              filter
              :placeholder="t('ui.vocabulary.select_placeholder')"
              class="w-full"
            />
          </div>
        </div>
        <div class="form-row">
          <div class="form-field">
            <label for="edit-coverage">{{ t('document.coverage') }}</label>
            <Select
              id="edit-coverage"
              v-model="form.coverage"
              :options="vocabularyOptionsFor('coverage')"
              showClear
              filter
              :placeholder="t('ui.vocabulary.select_placeholder')"
              class="w-full"
            />
          </div>
          <div class="form-field">
            <label for="edit-rights">{{ t('document.rights') }}</label>
            <Select
              id="edit-rights"
              v-model="form.rights"
              :options="vocabularyOptionsFor('rights')"
              showClear
              filter
              :placeholder="t('ui.vocabulary.select_placeholder')"
              class="w-full"
            />
          </div>
        </div>
      </div>

      <!-- Custom metadata fields (admin-defined) -->
      <div v-if="metadataDefinitions.length" class="custom-metadata">
        <h3 class="custom-metadata-heading">{{ t('ui.metadata.custom_fields') }}</h3>
        <div v-for="def in metadataDefinitions" :key="def.id" class="form-field">
          <label :for="`meta-${def.id}`">{{ def.name }}</label>
          <ToggleSwitch
            v-if="def.type === 'BOOLEAN'"
            :inputId="`meta-${def.id}`"
            :modelValue="metadataValues[def.id] === true"
            @update:modelValue="(v: boolean) => { metadataValues[def.id] = v; onBooleanToggle(def.id) }"
          />
          <DatePicker
            v-else-if="def.type === 'DATE'"
            :inputId="`meta-${def.id}`"
            v-model="(metadataValues[def.id] as Date)"
            dateFormat="yy-mm-dd"
            showButtonBar
            class="w-full"
          />
          <InputNumber
            v-else-if="def.type === 'INTEGER'"
            :inputId="`meta-${def.id}`"
            v-model="(metadataValues[def.id] as number)"
            @input="onNumberInput(def.id, $event)"
            @update:modelValue="onNumberCommitted(def.id)"
            :useGrouping="false"
            class="w-full"
          />
          <InputNumber
            v-else-if="def.type === 'FLOAT'"
            :inputId="`meta-${def.id}`"
            v-model="(metadataValues[def.id] as number)"
            @input="onNumberInput(def.id, $event)"
            @update:modelValue="onNumberCommitted(def.id)"
            :useGrouping="false"
            :minFractionDigits="1"
            :maxFractionDigits="6"
            class="w-full"
          />
          <Select
            v-else-if="def.type === 'VOCABULARY'"
            :inputId="`meta-${def.id}`"
            v-model="(metadataValues[def.id] as string)"
            :options="vocabularyOptionsFor(def.vocabulary)"
            showClear
            filter
            :placeholder="t('ui.vocabulary.select_placeholder')"
            class="w-full"
          />
          <InputText
            v-else
            :id="`meta-${def.id}`"
            v-model="(metadataValues[def.id] as string)"
            class="w-full"
          />
        </div>
      </div>
    </form></template></Card>

    <!-- Files section -->
    <Card class="mt-3"><template #content><div class="doc-edit-files">
      <h3 class="files-heading">{{ t('ui.files') }}</h3>

      <!-- Existing files (edit mode) -->
      <div v-if="existingFiles.length" class="existing-files">
        <div v-for="file in existingFiles" :key="file.id" class="file-row">
          <i :class="file.mimetype.startsWith('image/') ? 'pi pi-image' : file.mimetype === 'application/pdf' ? 'pi pi-file-pdf' : 'pi pi-file'" class="file-icon" />
          <button type="button" class="file-name" @click="openPreview(file)">{{ displayName(file.name, t) }}</button>
          <span class="file-size">{{ formatFileSize(file.size) }}</span>
          <Button
            icon="pi pi-times"
            text
            rounded
            severity="danger"
            size="small"
            @click="confirmDeleteExisting(file)"
            :aria-label="t('ui.remove_file')"
          />
        </div>
      </div>

      <!-- PrimeVue FileUpload (deferred — files upload on save) -->
      <FileUpload
        ref="fileUploadRef"
        mode="advanced"
        :chooseLabel="t('ui.choose')"
        multiple
        customUpload
        :showUploadButton="false"
        :showCancelButton="false"
        @select="onFileSelect"
        @remove="onFileRemove"
        @clear="onFileClear"
      >
        <template #empty>
          <div class="file-upload-empty">
            <i class="pi pi-cloud-upload" aria-hidden="true" />
            <span>{{ t('ui.drag_or_choose') }}</span>
          </div>
        </template>
      </FileUpload>

      <!-- Camera capture: opens the device camera on mobile; photos queue for save. -->
      <CameraCaptureButton @capture="onCameraCapture" />

      <!-- .eml import (create only): builds a whole document from an email file via
           the dedicated endpoint, then navigates to it. Separate from the file queue. -->
      <div v-if="!isEdit" class="eml-import">
        <input
          ref="emlInputRef"
          type="file"
          accept=".eml,message/rfc822"
          class="eml-input"
          @change="onEmlSelected"
        />
        <Button
          type="button"
          :label="t('ui.import_eml')"
          icon="pi pi-envelope"
          severity="secondary"
          outlined
          size="small"
          :loading="importingEml"
          :disabled="busy"
          @click="triggerEmlPicker"
        />
        <span class="eml-hint">{{ t('ui.import_eml_hint') }}</span>
      </div>

      <!-- Real per-file upload progress while saving. -->
      <UploadProgressList
        v-if="uploadingFiles"
        :names="pendingFiles.map((f) => f.name)"
        :progress="uploadProgress"
      />

      <p v-else-if="pendingFiles.length" class="upload-hint">
        {{ t('ui.files_upload_hint', { count: pendingFiles.length }) }}
      </p>
    </div></template></Card>

    <!-- Safe in-app file preview (#144). -->
    <FilePreviewDialog v-model:visible="previewVisible" :file="previewFile" />

    <!-- #288: the create-tag side panel. Renders nothing at all while closed, so this view's
         default state — the one the rich-description visual baseline captures — is unchanged. -->
    <TagCreatePanel
      :key="formKey"
      v-model:visible="tagPanelVisible"
      :initial-name="tagPanelName"
      :document-title="form.title"
      :tags="tagFilter.allTags"
      @created="onTagCreated"
    />
  </div>
</template>

<style scoped>
.doc-edit {
  padding: 1.5rem;
  max-width: 720px;
}

.doc-edit-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1.25rem;
}
.doc-edit-header h1 {
  margin: 0;
  font-size: 1.375rem;
  font-weight: 600;
}
.doc-edit-actions {
  display: flex;
  gap: 0.5rem;
}

.doc-edit-form {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.form-field {
  margin-bottom: 1.125rem;
}
.form-field label {
  display: block;
  margin-bottom: 0.375rem;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--p-text-color);
}
.label-hint {
  font-weight: 400;
  color: var(--p-text-muted-color);
}

.form-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1rem;
}

.advanced-toggle {
  color: var(--teedy-brand);
  margin-bottom: 0.75rem;
}

.advanced-fields {
  border-top: 1px solid var(--p-content-border-color);
  padding-top: 1rem;
}

.custom-metadata {
  border-top: 1px solid var(--p-content-border-color);
  padding-top: 1rem;
  margin-top: 0.25rem;
}
.custom-metadata-heading {
  margin: 0 0 0.875rem;
  font-size: 0.9375rem;
  font-weight: 600;
}

/* Files section */
.doc-edit-files {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.files-heading {
  margin: 0 0 0.75rem;
  font-size: 1rem;
  font-weight: 600;
}

.file-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0;
  border-bottom: 1px solid var(--p-content-border-color);
}
.file-row:last-of-type {
  border-bottom: none;
}
.file-row.pending {
  opacity: 0.7;
}

.file-icon {
  color: var(--p-text-muted-color);
  font-size: 0.875rem;
  flex-shrink: 0;
}

.file-name {
  flex: 1;
  min-width: 0;
  font-size: 0.875rem;
  color: var(--p-text-color);
  text-decoration: none;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
  font-family: inherit;
}
.file-name:hover {
  text-decoration: underline;
  color: var(--teedy-brand);
}

.file-size {
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
  flex-shrink: 0;
}

.file-upload-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.375rem;
  padding: 0.75rem 0;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}
.file-upload-empty i {
  font-size: 1.5rem;
}

.upload-hint {
  margin: 0.25rem 0 0;
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}

.eml-import {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  flex-wrap: wrap;
}
.eml-input {
  display: none;
}
.eml-hint {
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}

/* Camera capture: hide the native input; the styled Button triggers it. */
@media (max-width: 640px) {
  .form-row {
    grid-template-columns: 1fr;
  }
  .doc-edit {
    padding: 1rem;
  }
  .doc-edit-header {
    flex-direction: column;
    align-items: stretch;
    gap: 0.75rem;
  }
  .doc-edit-actions {
    justify-content: flex-end;
  }
}
</style>
