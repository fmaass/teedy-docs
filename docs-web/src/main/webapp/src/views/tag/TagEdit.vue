<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/vue-query'
import { listTags, getTag, getTagStats, updateTag, deleteTag, splitSynonym } from '../../api/tag'
import { queryKeys, tagCountKeys } from '../../api/queryKeys'
import type { AclEntry } from '../../api/acl'
import Button from 'primevue/button'
import { useToast } from 'primevue/usetoast'
import { useConfirm } from 'primevue/useconfirm'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useTagFilterStore } from '../../stores/tagFilter'
import TagForm, { type TagFormAcl } from '../../components/TagForm.vue'

const props = defineProps<{ id: string }>()
const { t } = useI18n()
const router = useRouter()
const toast = useToast()
const confirm = useConfirm()
const { confirmDanger } = useConfirmDanger()
const queryClient = useQueryClient()
const tagFilter = useTagFilterStore()

const name = ref('')
const color = ref('2aabd2')
const parent = ref<string | null>(null)
const icon = ref<string | null>(null)
// #280. Seeded from the tag DETAIL rather than the cached list, because the detail read is the
// one this page already refetches after every change; `synonyms` is undefined only while that
// read is in flight, and the form renders its (empty) chips editor from the moment it lands.
const synonyms = ref<string[]>([])
// TEEDY-154. What the SERVER holds, seeded from the same detail read as `synonyms` below.
const storedSynonyms = ref<string[]>([])
// TEEDY-125 review. The synonym field is REPLACE semantics, and the chips can be seeded from a
// detail that is no longer what the server holds — a cached read from before a tag merge, kept on
// screen while the refetch runs or after it failed. A save therefore sends the synonyms only when
// the user changed them; otherwise it omits the field and the server leaves them untouched.
const synonymsEdited = ref(false)

const { data: tags } = useQuery({
  queryKey: ['tags'],
  queryFn: () => listTags().then((r) => r.data.tags),
  staleTime: 60_000,
})

// Tag detail carries the direct ACLs, the caller's writability, and the creator (whose
// base grants are immutable). Refetched after every ACL change so the list stays live.
const {
  data: detail,
  refetch: refetchDetail,
  fetchStatus: detailFetchStatus,
  isSuccess: detailLoaded,
} = useQuery({
  queryKey: computed(() => ['tag', props.id]),
  // The id comes from the key, not the route: a fetch paused offline runs on reconnect, by which
  // time the page may show another tag, and its answer is stored under THIS key.
  queryFn: ({ queryKey: [, id] }) => getTag(id as string).then((r) => r.data),
})

// Per-tag document counts — the source for the READ grant-disclosure count, which
// states how many documents a READ grant hands over. On the app-wide
// `queryKeys.tagStats()` key rather than a page-private one: only the shared key is in
// `tagCountKeys`, so a document tag add/remove/bulk edit made elsewhere in the session
// stales this count too. Under its own key the disclosure kept quoting the count as it
// stood when this page was first opened.
const { data: tagStats } = useQuery({
  queryKey: queryKeys.tagStats(),
  queryFn: () => getTagStats().then((r) => r.data),
  select: (body) => body.stats,
  staleTime: 60_000,
})

const tagAcls = computed<AclEntry[]>(() => detail.value?.acls ?? [])
const tagWritable = computed(() => detail.value?.writable ?? false)
const docCount = computed(() => tagStats.value?.[props.id] ?? 0)

// #281: one click from here to the documents carrying this tag. #289: it must use
// the REPLACE-semantics action, not the additive chip one — the tag filter survives
// the trip to /tag/<id> and this page hides the filter panel, so a second visit used
// to AND the two tags together and land on an empty list with nothing visible to
// clear. showDocumentsForTag resets the filter and then runs the very same canonical
// selectTag path the sidebar/table/gallery chips use, so the landing document list
// still carries the full filter state (URL query, selected panel node, tree-mode
// ancestors) rather than a hand-built URL.
function viewDocuments() {
  tagFilter.showDocumentsForTag(props.id)
}

// Distinct WRITE holders currently on the tag (by target id). The server refuses to remove
// the final one; the client mirrors that so the UI never offers a doomed delete.
const distinctWriteHolders = computed(
  () => new Set(tagAcls.value.filter((a) => a.perm === 'WRITE').map((a) => a.id)).size,
)

// Which rows the editor must render as non-removable:
//   - the tag creator's own base READ/WRITE grants (mandatory, backend-protected), and
//   - the sole remaining WRITE holder's row — even a NON-creator one, which arises when the
//     creator's account is deleted (UserDao.delete soft-deletes their ACLs, leaving a
//     non-creator sole owner). Without this the server's last-write guard would reject a
//     delete the UI had offered — the exact guaranteed-fail toast #88 removes.
// A string result gives the lock marker a reason-specific label.
function isOwnerBaseAcl(acl: AclEntry): boolean | string {
  if (acl.type === 'USER' && !!detail.value && acl.name === detail.value.creator) return true
  if (acl.perm === 'WRITE' && distinctWriteHolders.value === 1) return t('ui.tag_acl.last_owner_locked')
  return false
}

// Granting READ on a tag reveals every document carrying it (now and later). Surface that
// inheritance with the current document count before the grant lands. WRITE (co-owner)
// grants are a deliberate ownership action and need no disclosure.
function confirmGrant(perm: 'READ' | 'WRITE'): Promise<boolean> {
  if (perm !== 'READ') return Promise.resolve(true)
  return new Promise((resolve) => {
    confirm.require({
      header: t('ui.tag_acl.disclose_header'),
      message: t('ui.tag_acl.disclose_message', { count: docCount.value }),
      icon: 'pi pi-eye',
      rejectProps: { severity: 'secondary', outlined: true },
      accept: () => resolve(true),
      reject: () => resolve(false),
      onHide: () => resolve(false),
    })
  })
}

function getDescendantIds(tagId: string, allTags: Array<{ id: string; parent: string | null }>): Set<string> {
  const ids = new Set<string>()
  const queue = [tagId]
  while (queue.length) {
    const current = queue.pop()!
    for (const tag of allTags) {
      if (tag.parent === current && !ids.has(tag.id)) {
        ids.add(tag.id)
        queue.push(tag.id)
      }
    }
  }
  return ids
}

const parentOptions = computed(() => {
  const allTags = tags.value ?? []
  const excluded = getDescendantIds(props.id, allTags)
  excluded.add(props.id)
  return [
    { label: t('ui.tags_page.none_root'), value: null },
    ...allTags
      .filter((tag) => !excluded.has(tag.id))
      .map((tag) => ({ label: tag.name, value: tag.id })),
  ]
})

// #288: everything the shared TagForm needs to render this page's permissions section. The
// data and its lifecycle stay here — the tag detail query above owns the ACL list, and
// `@acl-changed` is what re-reads it after a grant lands on the server.
const aclState = computed<TagFormAcl>(() => ({
  sourceId: props.id,
  entries: tagAcls.value,
  writable: tagWritable.value,
  immutable: isOwnerBaseAcl,
  beforeAdd: confirmGrant,
}))

function loadFromCache() {
  const tag = tags.value?.find((item) => item.id === props.id)
  if (tag) {
    name.value = tag.name
    color.value = tag.color.replace('#', '')
    parent.value = tag.parent
    // Absent means no icon (#287) — the tag list omits the key rather than sending null.
    icon.value = tag.icon ?? null
  }
}

watch([tags, () => props.id], loadFromCache, { immediate: true })

// The synonyms come off the detail read and are re-seeded whenever it lands — including after a
// save, which is what makes the chips show what the SERVER stored (a name normalized on the way
// in, a case-duplicate collapsed) rather than what was typed.
//
// `storedSynonyms` is the same list kept apart from the editable one: it is what the SERVER
// holds, and the only thing there is anything to split off (TEEDY-154). The draft may hold chips
// that have only been typed; those are not synonyms yet.
watch(
  detail,
  (value) => {
    synonyms.value = [...(value?.synonyms ?? [])]
    storedSynonyms.value = [...(value?.synonyms ?? [])]
    synonymsEdited.value = false
  },
  { immediate: true },
)

function editSynonyms(value: string[]) {
  synonyms.value = value
  synonymsEdited.value = true
}

// An edit made to chips that came from a stale or failed read would be sent as the WHOLE list and
// replace what the server holds, so it is only saved once a fresh detail is on screen — whose
// arrival re-seeds the chips anyway. "Idle and successful" rather than "not fetching": offline a
// refetch is paused, which is neither fetching nor failed, and a save queued then would run on
// reconnect ahead of that refetch.
const synonymsSavable = computed(
  () => !synonymsEdited.value || (detailFetchStatus.value === 'idle' && detailLoaded.value),
)

interface TagSave {
  id: string
  name: string
  color: string
  parent: string | undefined
  icon: string | null
  synonyms: string[] | undefined
}

// The payload is fixed at the click, not read when the request goes out: offline a save is queued
// and runs on reconnect, and the form stays editable meanwhile, so reading it then would send
// whatever was typed after the click — including chip edits `synonymsSavable` never got to judge.
function saveSnapshot(): TagSave {
  return {
    id: props.id,
    name: name.value,
    color: '#' + color.value,
    parent: parent.value ?? undefined,
    icon: icon.value,
    synonyms: synonymsEdited.value ? [...synonyms.value] : undefined,
  }
}

const { mutate: saveTag, isPending: loading } = useMutation({
  mutationFn: (payload: TagSave) =>
    updateTag(payload.id, payload.name, payload.color, payload.parent, payload.icon, payload.synonyms),
  onSuccess: (_data, payload) => {
    queryClient.invalidateQueries({ queryKey: ['tags'] })
    // A parent's tree number is its whole subtree's, computed on the server: moving this tag
    // changes the numbers of both the old and the new parent (TEEDY-237).
    for (const key of tagCountKeys) queryClient.invalidateQueries({ queryKey: key })
    // Re-read the tag so the chips show what was actually stored, and so a later save is judged
    // against the state the server now holds. The SAVED tag, which is not necessarily the one on
    // screen: a save queued offline runs on reconnect, after the user may have moved on.
    toast.add({ severity: 'success', summary: t('ui.tag_edit.tag_updated'), life: 2000 })
    // Returned so the save stays pending — and the chips locked — until that re-read has replaced
    // them: an edit made before it lands would be thrown away with the old chips. Without
    // `throwOnError` a failed re-read resolves this promise rather than rejecting it, so it can
    // neither keep the chips locked nor turn the accepted save into an error.
    return queryClient.invalidateQueries({ queryKey: ['tag', payload.id] })
  },
  onError: (error) => {
    // #280: a collision is refused by NAME ("Versicherung is already a synonym of Insurance"),
    // and that sentence is the whole point of rejecting at save time — a generic "failed to
    // update" would leave the user guessing which chip to take out.
    const message = (error as { response?: { data?: { message?: string } } }).response?.data?.message
    toast.add({
      severity: 'error',
      summary: t('ui.tag_edit.failed_update'),
      detail: message || undefined,
      life: 6000,
    })
  },
})

// The guard is judged here, at the click, because that is the moment the payload is fixed; the
// disabled button is the same rule shown to the user.
function save() {
  if (!synonymsSavable.value) return
  saveTag(saveSnapshot())
}

// --- Splitting a synonym off into its own tag (TEEDY-154) ---
//
// The promote (TEEDY-153) is two form edits the ordinary Save persists. This is not: it removes
// a synonym from THIS tag and creates ANOTHER one, which no tag write expresses, so it is a call
// of its own and the page owns it. The form only reports which chip was picked.

/** The same case-insensitive fold the form uses; never `toLocaleLowerCase` (#266 Turkish I). */
function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

/**
 * Ask, then split.
 *
 * The confirmation names BOTH tags and states what happens to the documents, because that is the
 * part nobody can see coming: nothing records which name a document was tagged through, so every
 * document stays on this tag and the new one starts empty. Saying it here is the whole reason
 * this action asks at all — it is not destructive, it is surprising.
 */
function handleSplit(synonym: string) {
  // The tag asked about, fixed now: the dialog can outlive a navigation to another tag.
  const tagId = props.id
  confirm.require({
    header: t('ui.tag_edit.synonym_split_title'),
    // The tag is named as the SERVER holds it, not as the form currently reads: an unsaved
    // rename in the box is not what the split will leave the documents on.
    message: t('ui.tag_edit.synonym_split_confirm', {
      name: synonym,
      tag: detail.value?.name ?? name.value,
    }),
    icon: 'pi pi-arrow-right',
    rejectProps: { severity: 'secondary', outlined: true },
    accept: () =>
      splitSynonym(tagId, synonym)
        .then(() => {
          if (props.id === tagId) {
            // APPLY THE ONE CHANGE LOCALLY rather than re-reading the tag. A refetch would re-seed
            // the whole form from the server and silently throw away everything the user has typed
            // and not yet saved — a half-finished rename, a colour, chips added since the page
            // loaded. The split changed exactly one thing this screen shows, so exactly that one
            // thing is applied: the word leaves both the draft chips and the stored set.
            synonyms.value = synonyms.value.filter((value) => !sameName(value, synonym))
            storedSynonyms.value = storedSynonyms.value.filter((value) => !sameName(value, synonym))
          } else {
            // Moved on meanwhile: the chips on screen belong to another tag, so only the split
            // tag's cached read is marked stale.
            queryClient.invalidateQueries({ queryKey: ['tag', tagId] })
          }
          // The tag list is marked stale so the new tag reaches every input that resolves against
          // it, but WITHOUT refetching now: `loadFromCache` re-seeds name/colour/parent/icon from
          // that query, so an eager refetch would overwrite the same unsaved edits by the other
          // route. The next screen to mount the query reads it fresh.
          queryClient.invalidateQueries({ queryKey: ['tags'], refetchType: 'none' })
          toast.add({
            severity: 'success',
            summary: t('ui.tag_edit.synonym_split_done', { name: synonym }),
            life: 3000,
          })
        })
        .catch((error) => {
          // A collision is refused BY NAME ("… is already a synonym of Beleg"), and that
          // sentence is the only thing that says which word is the problem.
          const message = (error as { response?: { data?: { message?: string } } }).response?.data
            ?.message
          toast.add({
            severity: 'error',
            summary: t('ui.tag_edit.synonym_split_failed'),
            detail: message || undefined,
            life: 6000,
          })
        }),
  })
}

function handleDelete() {
  // The tag asked about, fixed now: the dialog can outlive a navigation to another tag.
  const tagId = props.id
  confirmDanger({
    message: t('ui.tag_edit.delete_confirm', { name: name.value }),
    header: t('ui.tag_edit.delete_tag'),
    accept: () => {
      deleteTag(tagId).then(() => {
        queryClient.invalidateQueries({ queryKey: ['tags'] })
        // The deleted tag's documents leave its ancestors' subtree numbers and every facet answer.
        for (const key of tagCountKeys) queryClient.invalidateQueries({ queryKey: key })
        toast.add({ severity: 'success', summary: t('ui.tag_edit.tag_deleted'), life: 2000 })
        router.push({ name: 'tags' })
      }).catch(() => {
        toast.add({ severity: 'error', summary: t('ui.tag_edit.failed_delete'), life: 3000 })
      })
    },
  })
}
</script>

<template>
  <div class="tag-edit-page">
    <div class="page-header">
      <h1>{{ t('ui.tag_edit.title') }}</h1>
      <router-link :to="{ name: 'tags' }" class="back-link">
        <i class="pi pi-arrow-left" /> {{ t('ui.back_to_tags') }}
      </router-link>
    </div>

    <div class="doc-count-row">
      <p class="tag-doc-count">{{ t('ui.tag_edit.document_count', { count: docCount }) }}</p>
      <Button
        class="view-docs-btn"
        :label="t('ui.tag_edit.view_documents')"
        icon="pi pi-file"
        link
        size="small"
        @click="viewDocuments"
      />
    </div>

    <!-- #288: the form itself is shared with the document editor's create-tag side panel.
         This page keeps its own chrome (the two cards, the field ids its e2e specs address,
         the Save/Delete row) and supplies the data; the fields and the permissions section
         are one implementation used by both. -->
    <TagForm
      v-model:name="name"
      v-model:color="color"
      v-model:icon="icon"
      v-model:parent="parent"
      :synonyms="synonyms"
      @update:synonyms="editSynonyms"
      :parent-options="parentOptions"
      :synonym-tags="tags ?? []"
      :synonym-tag-id="props.id"
      :stored-synonyms="storedSynonyms"
      id-prefix="tag"
      :acl="aclState"
      max-width="480px"
      @acl-changed="refetchDetail"
      :synonyms-disabled="loading"
      @split-synonym="handleSplit"
    >
      <template #actions>
        <div class="flex gap-2 mt-4">
          <Button
            :label="t('save')"
            icon="pi pi-check"
            :loading="loading"
            :disabled="!synonymsSavable"
            @click="save()"
          />
          <Button :label="t('delete')" icon="pi pi-trash" severity="danger" outlined @click="handleDelete" />
        </div>
      </template>
    </TagForm>
  </div>
</template>

<style scoped>
.tag-edit-page {
  padding: 1.5rem;
  max-width: 600px;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1.25rem;
}
.page-header h1 {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 600;
}

.back-link {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
  text-decoration: none;
}
.back-link:hover {
  color: var(--p-primary-color);
  text-decoration: none;
}

.doc-count-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  max-width: 480px;
  margin-bottom: 0.75rem;
}
.tag-doc-count {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}
.view-docs-btn {
  padding-block: 0;
  padding-inline: 0;
}

/* The form's own styles (fields, colour row, permissions section, card spacing) moved to
   components/TagForm.vue with the markup they belong to — a scoped rule only reaches the
   template it is written in. */
</style>
