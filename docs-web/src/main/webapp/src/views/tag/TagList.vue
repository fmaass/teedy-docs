<script setup lang="ts">
import { ref, computed, onBeforeUnmount, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useQuery, useMutation, useQueryClient } from '@tanstack/vue-query'
import {
  listTags,
  getTagStats,
  getTagMaintenance,
  deleteTagSubtree,
  deleteUnusedTags,
  type Tag,
  type TagMaintenanceItem,
  type TagDeletionReport,
  type TagMergeReport,
} from '../../api/tag'
import { queryKeys, tagCountKeys } from '../../api/queryKeys'
import Tree from 'primevue/tree'
import InputText from 'primevue/inputtext'
import Select from 'primevue/select'
import ColorPicker from 'primevue/colorpicker'
import Button from 'primevue/button'
import Card from 'primevue/card'
import Dialog from 'primevue/dialog'
import Message from 'primevue/message'
import ContextMenu from 'primevue/contextmenu'
import { useToast } from 'primevue/usetoast'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useTagCreate, DEFAULT_TAG_COLOR } from '../../composables/useTagCreate'
import { useTreeFilterExpansion } from '../../composables/useTreeFilterExpansion'
import { useSynonymVisibility } from '../../composables/useSynonymVisibility'
import { synonymTreeHit } from '../../utils/tagSynonyms'
import SynonymToggle from '../../components/SynonymToggle.vue'
import TagSynonymsInline from '../../components/TagSynonymsInline.vue'
import ErrorState from '../../components/ErrorState.vue'
import TagForm from '../../components/TagForm.vue'
import TagDuplicateNotice from '../../components/TagDuplicateNotice.vue'
import TagIconField from '../../components/TagIconField.vue'
import TagIconMark from '../../components/TagIconMark.vue'
import TagIconSetManager from '../../components/TagIconSetManager.vue'
import TagMergeDialog from '../../components/TagMergeDialog.vue'
import { invalidateAfterTagMerge } from '../../utils/tagMergeCache'
import { tagPath } from '../../utils/tagPath'

const { t } = useI18n()
const router = useRouter()
const toast = useToast()
const { confirmDanger } = useConfirmDanger()
const queryClient = useQueryClient()

const newTagName = ref('')
const newTagColor = ref(DEFAULT_TAG_COLOR)
const newTagParent = ref<string | null>(null)
const newTagIcon = ref<string | null>(null)

// #306 — "let permissions be set directly in the tag-management CREATE flow" (the reporter).
// Creating a tag here used to mean creating it bare, finding it in the tree, opening it, and
// only then reaching a permissions section. The full form — the SAME components/TagForm.vue
// the tag edit page and the #288 side panel host, permissions section included — is one click
// away, and the grants set in it are applied to the tag the moment it has an id.
//
// It EXPANDS rather than replacing the compact row, so the page's resting state is unchanged:
// that row is the seeding path of six e2e specs and the surface #86's German button-geometry
// gate measures (e2e/mobile-button-overflow.spec.ts). Both states drive the same three fields
// and the same create call — only the second one can reach the permissions.
const fullForm = ref(false)

// The shared create contract: the grants collected while the tag has no id, and the call that
// creates it and applies them (composables/useTagCreate.ts, shared with TagCreatePanel).
const {
  errorMessage: createError,
  aclState: createAclState,
  addGrant,
  removeGrant,
  reset: resetCreateGrants,
  create,
} = useTagCreate()

// This page's own in-flight flag, covering its WHOLE create — the request and the tail that
// clears the draft and refreshes the tree. It is the host's, not the shared composable's, for
// the same reason the side panel keeps its own: a flag released when the request came back
// would re-open the Cancel (which resets the very draft the tail is still finishing with).
const creating = ref(false)

const { data: tags, isLoading, isError, refetch } = useQuery({
  queryKey: ['tags'],
  queryFn: () => listTags().then((r) => r.data.tags),
  staleTime: 60_000,
})

const tagList = computed(() => tags.value ?? [])

// #298: tag management is where tags get cleaned up, so every node carries its own
// document count. ONE query for the whole tree — the endpoint already returns the
// full tagId -> count map, so a per-node request would be N round-trips for data
// that arrives in one. Deliberately unlike the sidebar facet panel (TagTreePanel),
// which rolls counts up the subtree and hides zeroes: here the count is the tag's
// OWN documents, and a zero is the answer being looked for (an unused tag), not
// noise. A tag absent from the map carries no documents, hence 0.
//
// The key is the app-wide `queryKeys.tagStats()`: only the shared one is in
// `tagCountKeys`, the list a document tag add/remove/bulk edit invalidates, so the counts
// on this page follow tagging done elsewhere in the session. The tag EDIT page reads that
// same entry, which makes this page's fetch the one that fills it — so
// `refetchOnMount: 'always'` is load-bearing, not a nicety: this is the cleanup screen,
// opening it must show the counts as they are now, and a shared entry left to go
// staleTime-old is exactly what showed a freshly-tagged tag as empty on the edit page
// (tags.spec.ts, #281).
const { data: tagStats, isSuccess: tagStatsLoaded } = useQuery({
  queryKey: queryKeys.tagStats(),
  queryFn: () => getTagStats().then((r) => r.data),
  select: (body) => body.stats,
  staleTime: 60_000,
  refetchOnMount: 'always',
})

// A count is only shown once the stats actually arrived. On this screen a 0 is an
// instruction ("nothing uses this tag, delete it"), so printing the `?? 0` fallback
// while the request is in flight — or after it FAILED — would invite deleting tags
// that hold documents. No data, no number. Once loaded, a tag missing from the map
// genuinely carries no documents and its 0 is real.
const countsLoaded = computed(() => tagStatsLoaded.value && !!tagStats.value)

function docCount(tagId: string): number {
  return tagStats.value?.[tagId] ?? 0
}

interface TagTreeNode {
  key: string
  label: string
  data: Tag
  children: TagTreeNode[]
}

const tagTreeNodes = computed(() => {
  const allTags = tagList.value
  const rootTags = allTags.filter((tag) => !tag.parent)
  function buildNode(tag: Tag): TagTreeNode {
    const children = allTags.filter((child) => child.parent === tag.id)
    return {
      key: tag.id,
      label: tag.name,
      data: tag,
      children: children.map(buildNode),
    }
  }
  return rootTags.map(buildNode)
})

const parentOptions = computed(() => [
  { label: t('ui.tags_page.none_root'), value: null },
  ...tagList.value.map((tag) => ({ label: tag.name, value: tag.id })),
])

const expandedKeys = ref<Record<string, boolean>>({})

// Reveals filter matches nested under collapsed parents and restores the user's expansion
// once the query is cleared (#279); shared with the sidebar tag tree.
const { onTreeFilterInput, filterBy, query } = useTreeFilterExpansion(expandedKeys, () => tagTreeNodes.value)

// Synonyms (#322), as in the sidebar tree and driven by the same switch.
const { visible: synonymsVisible } = useSynonymVisibility()
const hasSynonyms = computed(() => tagList.value.some((tag) => (tag.synonyms ?? []).length > 0))

function showsSynonyms(tag: Tag): boolean {
  return synonymsVisible.value && (tag.synonyms ?? []).length > 0
}

// Shown whether or not synonyms are: a node found by a word that is not its name must say why.
function nodeVia(tag: Tag): string | null {
  return query.value.trim() ? synonymTreeHit(tag, query.value) : null
}

async function handleAddTag() {
  if (creating.value) return
  // SNAPSHOT the fields before the first await — every one of them stays editable while the
  // request is in flight, and the grants are snapshotted the same way inside `create`.
  const draft = {
    name: newTagName.value.trim(),
    color: '#' + newTagColor.value,
    parent: newTagParent.value,
    icon: newTagIcon.value,
  }
  if (!draft.name) return

  creating.value = true
  try {
    const outcome = await create(draft)
    // The create failed: `createError` carries the server's own reason (a name that is already
    // a synonym, an illegal character, a parent that has gone) and the draft stays exactly as it
    // was, so the name and the collected grants can be corrected rather than retyped.
    if (!outcome) return

    newTagName.value = ''
    newTagParent.value = null
    newTagIcon.value = null
    // The grants that were just applied belong to the tag that now exists — they must not
    // follow the next one into a second tag.
    resetCreateGrants()
    queryClient.invalidateQueries({ queryKey: queryKeys.tags() })
    // A tag absent from the maintenance verdict reads as not deletable; the new, empty tag
    // must be deletable at once. Its counts are 0, so no other count is stale.
    queryClient.invalidateQueries({ queryKey: queryKeys.tagMaintenance() })
    toast.add(
      outcome.grantFailed
        ? { severity: 'error', summary: t('ui.acl_editor.failed_add'), life: 3000 }
        : { severity: 'success', summary: t('ui.tags_page.tag_created'), life: 2000 },
    )
  } finally {
    creating.value = false
  }
}

/** Open the full form, carrying whatever is already typed in the compact row into it. */
function openFullForm() {
  createError.value = null
  fullForm.value = true
}

/**
 * Abandon the draft and fold the form away again. Refused while a create is in flight — the
 * running request would be left applying the grants of a draft the card no longer shows. The
 * button is disabled for the duration too, so this is the last line rather than the only one.
 */
function cancelFullForm() {
  if (creating.value) return
  newTagName.value = ''
  newTagColor.value = DEFAULT_TAG_COLOR
  newTagParent.value = null
  newTagIcon.value = null
  resetCreateGrants()
  fullForm.value = false
}

function selectTag(node: { key: string }) {
  if (mergeMode.value) return
  router.push({ name: 'tag-edit', params: { id: node.key } })
}

// ---------------------------------------------------------------------------------------------
// TEEDY-125 — merging tags. A separate MODE rather than a second way to click: outside it the
// tree is single-select and a click opens the tag, exactly as before. Inside it the tree is
// multi-select (PrimeVue's metaKeySelection is off by default, so a plain click or tap toggles a
// tag — no modifier key, which a phone does not have) and nothing navigates.
// ---------------------------------------------------------------------------------------------
const mergeMode = ref(false)
const treeSelection = ref<Record<string, boolean>>({})
const mergeDialogVisible = ref(false)

const mergeSelection = computed(() =>
  tagList.value
    .filter((tag) => treeSelection.value[tag.id])
    // The path, because names repeat across branches ("2024" under Personal and under Business)
    // and the dialog asks which of them survives.
    .map((tag) => ({ id: tag.id, name: tag.name, path: tagPath(tagList.value, tag.id) })),
)

function startMerge() {
  treeSelection.value = {}
  mergeMode.value = true
}

function endMerge() {
  mergeMode.value = false
  mergeDialogVisible.value = false
  treeSelection.value = {}
}

function onMerged(report: TagMergeReport) {
  invalidateAfterTagMerge(queryClient)
  mergeMode.value = false
  treeSelection.value = {}
  toast.add({
    severity: 'success',
    summary: t('ui.tag_merge.result', { target: report.target.name, documents: report.documentCount }),
    life: 4000,
  })
}

// ---------------------------------------------------------------------------------------------
// #298 parts 1 and 2 — removing unused tags.
//
// Only a FULLY unused subtree may go: the tag itself carries no document and neither does any
// descendant. Nothing still on a document is ever deleted, and nothing is un-assigned to make a
// tag deletable ("as long as tags are sticking to any doc, do not delete them generally" — the
// reporter). An unused chain of parents above a USED deep child therefore keeps its structure.
//
// The verdict is the SERVER's, read whole from /tag/maintenance and never recomputed here: it
// depends on tags this account may not even see (a hidden used child under a visible parent), so
// a client-side roll-up of the counts shown in the tree would offer deletes the server refuses —
// and, worse, would read an unreachable branch as empty. A missing verdict therefore disables
// every delete rather than defaulting to "unused".
// ---------------------------------------------------------------------------------------------
const { data: maintenance } = useQuery({
  queryKey: queryKeys.tagMaintenance(),
  queryFn: () => getTagMaintenance().then((r) => r.data.tags),
  staleTime: 60_000,
  // Same reason as the counts above: this is the cleanup screen, so opening it must ask again
  // rather than answer from whatever the session cached.
  refetchOnMount: 'always',
})

const maintenanceById = computed(() => {
  const map = new Map<string, TagMaintenanceItem>()
  for (const item of maintenance.value ?? []) map.set(item.id, item)
  return map
})

function isDeletable(tagId: string): boolean {
  return maintenanceById.value.get(tagId)?.deletable ?? false
}

/** The reason a node's delete is disabled, as the tooltip and the context menu state it. */
function deleteHint(tagId: string): string {
  const item = maintenanceById.value.get(tagId)
  if (!item) return t('ui.tags_page.blocked_unknown')
  if (item.deletable) return t('ui.tags_page.delete_unused_tag')
  switch (item.reason) {
    case 'documents':
      return t('ui.tags_page.blocked_documents', { count: item.subtreeDocuments })
    // The count beside the node is ACTIVE documents only, so a tag held by the trash shows a 0.
    // Quoting that count here would send the user looking through a list the document is not in.
    case 'trash':
      return t('ui.tags_page.blocked_trash')
    case 'rule':
      return t('ui.tags_page.blocked_rule')
    case 'other':
      return t('ui.tags_page.blocked_other')
    default:
      return t('ui.tags_page.blocked_unknown')
  }
}

/** Descendants of a tag in the visible tree — how many tags a subtree delete takes along. */
function descendantCount(tagId: string): number {
  const children = new Map<string, string[]>()
  for (const tag of tagList.value) {
    if (tag.parent) {
      const list = children.get(tag.parent)
      if (list) list.push(tag.id)
      else children.set(tag.parent, [tag.id])
    }
  }
  let count = 0
  const queue = [tagId]
  while (queue.length) {
    for (const childId of children.get(queue.pop()!) ?? []) {
      count++
      queue.push(childId)
    }
  }
  return count
}

function invalidateAfterTagRemoval() {
  queryClient.invalidateQueries({ queryKey: queryKeys.tags() })
  for (const key of tagCountKeys) {
    queryClient.invalidateQueries({ queryKey: key })
  }
}

function reportDeletion(report: TagDeletionReport) {
  toast.add({
    severity: 'success',
    summary: t('ui.tags_page.deleted_report', {
      count: report.tags.length,
      names: report.tags.map((tag) => tag.name).join(', '),
    }),
    life: 4000,
  })
  // The server re-checks each tag immediately before removing it and keeps one that became used in
  // the meantime. Saying so is the honest half of the report: without it a kept tag is
  // indistinguishable from one that was never in the run.
  if (report.blocked.length) {
    toast.add({
      severity: 'warn',
      summary: t('ui.tags_page.deleted_skipped', {
        names: report.blocked.map((tag) => tag.name).join(', '),
      }),
      life: 6000,
    })
  }
}

function reportDeletionFailure() {
  toast.add({ severity: 'error', summary: t('ui.tag_edit.failed_delete'), life: 3000 })
}

/**
 * Asks before deleting, always — the confirm names the tag and, when the branch has children,
 * how many tags go with it, so nobody removes a whole subtree thinking they clicked one tag.
 */
function requestDelete(tagId: string) {
  if (!isDeletable(tagId)) return
  const item = maintenanceById.value.get(tagId)!
  const descendants = descendantCount(tagId)
  confirmDanger({
    header: t('ui.tags_page.delete_unused_tag'),
    message: descendants
      ? t('ui.tags_page.delete_subtree_confirm', { name: item.name, count: descendants + 1 })
      : t('ui.tags_page.delete_tag_confirm', { name: item.name }),
    accept: () =>
      deleteTagSubtree(tagId)
        .then((response) => {
          invalidateAfterTagRemoval()
          reportDeletion(response.data)
        })
        .catch(reportDeletionFailure),
  })
}

// Right-click on a node, the affordance the reporter asked for. The menu carries the same
// verdict as the row button, and states the reason as a second, permanently disabled entry —
// a greyed-out command with no explanation is what made the old per-document menu confusing.
const nodeMenu = useTemplateRef<InstanceType<typeof ContextMenu>>('nodeMenu')
const menuTagId = ref<string | null>(null)

const nodeMenuItems = computed(() => {
  const tagId = menuTagId.value
  if (!tagId) return []
  const deletable = isDeletable(tagId)
  const items = [
    {
      label: t('ui.tags_page.delete_unused_tag'),
      icon: 'pi pi-trash',
      disabled: !deletable,
      command: () => requestDelete(tagId),
    },
  ]
  if (!deletable) {
    items.push({
      label: deleteHint(tagId),
      icon: 'pi pi-info-circle',
      disabled: true,
      command: () => {},
    })
  }
  return items
})

// PrimeVue's own outside-click dismissal does not close THIS menu. MEASURED on primevue 4.5.5
// (e2e probe, 2026-08-25): with the menu open, a capture-phase document listener sees the click
// on an element outside the panel — `menuInDom=true, menuContainsTarget=false` — and the panel
// stays open regardless; only Escape or picking an item closes it. A context menu that survives a
// click elsewhere on the page sits over the tree it is meant to act on, so the page binds its own
// dismissal.
//
// It is bound HERE, when the menu is opened, and deliberately not on the component's `show`
// event: `show` is emitted from the very same after-enter hook that binds the component's own
// (ineffective) outside-click listener, so a dismissal hung off it would inherit whatever keeps
// that one from working. A right-click emits no `click`, so the listener cannot see the event
// that opened the menu and dismiss it immediately.
function openNodeMenu(event: MouseEvent, tagId: string) {
  menuTagId.value = tagId
  nodeMenu.value?.show(event)
  document.addEventListener('click', dismissNodeMenu, true)
}

function dismissNodeMenu(event: MouseEvent) {
  const panel = document.querySelector('.p-contextmenu')
  if (panel && panel.contains(event.target as Node)) return
  unbindNodeMenuDismiss()
  nodeMenu.value?.hide()
}

// Also called from the menu's `hide` event, so picking an item (which PrimeVue closes the menu
// for) leaves no listener behind. Re-binding is idempotent, so a `hide` that never arrives costs
// nothing — the next outside click unbinds anyway.
function unbindNodeMenuDismiss() {
  document.removeEventListener('click', dismissNodeMenu, true)
}

// The menu can still be open when the route changes, and a listener left on `document` would
// outlive the page that owns it.
onBeforeUnmount(unbindNodeMenuDismiss)

// The instance-wide cleanup. Two deliberate steps: opening the dialog PREVIEWS what would go
// and deletes nothing, and the confirm inside it deletes and then reports exactly what went.
const cleanupVisible = ref(false)
const cleanupResult = ref<TagDeletionReport | null>(null)

const cleanupRoots = computed(() => (maintenance.value ?? []).filter((item) => item.root))
const cleanupTotal = computed(() => (maintenance.value ?? []).filter((item) => item.deletable).length)

function openCleanup() {
  cleanupResult.value = null
  cleanupVisible.value = true
}

const { mutate: runCleanup, isPending: cleanupPending } = useMutation({
  mutationFn: () => deleteUnusedTags().then((r) => r.data),
  onSuccess: (report) => {
    cleanupResult.value = report
    invalidateAfterTagRemoval()
    reportDeletion(report)
  },
  onError: reportDeletionFailure,
})
</script>

<template>
  <div class="tag-list-page">
    <div class="page-header">
      <h1>{{ t('ui.tags_page.title') }}</h1>
      <p class="page-subtitle">{{ t('ui.tags_page.subtitle') }}</p>
    </div>

    <!-- Create tag. Two states over ONE draft: the compact row it has always been, and — since
         #306 — the shared full form, which is the only one of the two that can reach the
         permissions of a tag that does not exist yet. -->
    <Card class="mb-4" style="max-width: 520px">
      <template #content>
        <h3 class="section-title">{{ t('ui.tags_page.create_tag') }}</h3>

        <template v-if="!fullForm">
          <div class="create-row">
            <ColorPicker v-model="newTagColor" />
            <InputText
              v-model="newTagName"
              :placeholder="t('ui.tags_page.tag_name_placeholder')"
              class="flex-1"
              aria-describedby="tag-new-name-duplicate"
              @keydown.enter="handleAddTag"
            />
          </div>
          <!-- #315: a name already among the visible tags is pointed out, never refused — so
               Enter and Create above keep working with the warning showing. -->
          <TagDuplicateNotice id="tag-new-name-duplicate" :tags="tagList" :name="newTagName" />
          <!-- #324 — the icon field, the SAME component the full form hosts, on the row itself.
               It was reachable only behind the button below, which says "Permissions": a user who
               never expanded that never saw the icon feature at all. It needs no tag id, so the
               compact card can host it directly, and the `tag-new` prefix is the full form's own —
               only one of the two states is ever mounted, so the ids cannot collide, and a choice
               made here is already in the draft if the reveal is opened afterwards. -->
          <TagIconField
            class="create-icon"
            :icon="newTagIcon"
            id-prefix="tag-new"
            @update:icon="newTagIcon = $event"
          />

          <div class="create-row">
            <!-- #314 — filterable like the shared form's parent picker, so finding a parent among
                 many tags works the same whether the tag is being created or edited. -->
            <Select
              v-model="newTagParent"
              :options="parentOptions"
              optionLabel="label"
              optionValue="value"
              :placeholder="t('ui.tags_page.parent_placeholder')"
              class="flex-1"
              showClear
              filter
            />
            <Button
              class="tag-create-btn"
              :label="t('create')"
              icon="pi pi-plus"
              :loading="creating"
              @click="handleAddTag"
            />
          </div>
          <div class="create-more">
            <Button
              class="tag-new-permissions-btn"
              :label="t('ui.tag_acl.title')"
              icon="pi pi-lock"
              text
              size="small"
              :aria-expanded="false"
              @click="openFullForm"
            />
          </div>
        </template>

        <!-- The same form the tag edit page and the document editor's create panel host, with
             its permissions section in deferred mode: the grants are collected here and applied
             the moment the tag has an id. `flat` because this card is already the surface. -->
        <TagForm
          v-else
          flat
          id-prefix="tag-new"
          v-model:name="newTagName"
          v-model:color="newTagColor"
          v-model:icon="newTagIcon"
          v-model:parent="newTagParent"
          :parent-options="parentOptions"
          :name-placeholder="t('ui.tags_page.tag_name_placeholder')"
          name-described-by="tag-new-name-duplicate"
          :acl="createAclState"
          @acl-add="addGrant"
          @acl-remove="removeGrant"
        >
          <template #name-hint>
            <TagDuplicateNotice id="tag-new-name-duplicate" :tags="tagList" :name="newTagName" />
          </template>
        </TagForm>

        <!-- The server's own reason for refusing a create (a name that is already a synonym, an
             illegal character, a parent that has gone), stated where the name is being typed. -->
        <Message v-if="createError" severity="error" :closable="false" class="tag-new-error">
          {{ createError }}
        </Message>

        <div v-if="fullForm" class="create-actions">
          <Button
            class="tag-create-btn"
            :label="t('create')"
            icon="pi pi-plus"
            :disabled="!newTagName.trim()"
            :loading="creating"
            @click="handleAddTag"
          />
          <Button
            class="tag-create-cancel-btn"
            :label="t('cancel')"
            severity="secondary"
            text
            :disabled="creating"
            @click="cancelFullForm"
          />
        </div>
      </template>
    </Card>

    <!-- The uploaded icon set (#287). Collapsed until asked for, and deliberately NOT a new
         Settings entry — the set exists to be put on tags, so it belongs where tags are made. -->
    <TagIconSetManager />

    <!-- Tag tree -->
    <Card>
      <template #content>
        <div class="tree-toolbar">
          <SynonymToggle v-if="hasSynonyms" class="tree-synonym-toggle" />
          <template v-if="mergeMode">
            <span class="merge-hint">{{ t('ui.tags_page.merge_hint', { count: mergeSelection.length }) }}</span>
            <Button
              class="tag-merge-cancel-btn"
              :label="t('cancel')"
              severity="secondary"
              text
              size="small"
              @click="endMerge"
            />
            <Button
              class="tag-merge-open-btn"
              :label="t('ui.tags_page.merge_open')"
              icon="pi pi-arrow-right-arrow-left"
              size="small"
              :disabled="mergeSelection.length < 2"
              @click="mergeDialogVisible = true"
            />
          </template>
          <Button
            v-else
            class="tag-merge-btn"
            :label="t('ui.tags_page.merge_start')"
            icon="pi pi-arrow-right-arrow-left"
            severity="secondary"
            outlined
            size="small"
            @click="startMerge"
          />
          <Button
            class="tag-cleanup-btn"
            :label="t('ui.tags_page.cleanup_unused')"
            icon="pi pi-eraser"
            severity="secondary"
            outlined
            size="small"
            @click="openCleanup"
          />
        </div>
        <div v-if="isLoading" class="text-muted text-sm">{{ t('ui.tags_page.loading_tags') }}</div>
        <!-- filterMode "lenient" (the default, stated deliberately — #279): a query
             matching a nested tag keeps its ancestor chain visible, and a query
             matching a parent keeps the parent's whole subtree. "strict" would prune
             every non-matching child of a matched parent — hiding exactly the
             sub-tags being looked for under a remembered branch name. -->
        <Tree
          v-else-if="tagTreeNodes.length"
          :value="tagTreeNodes"
          v-model:expandedKeys="expandedKeys"
          v-model:selectionKeys="treeSelection"
          :selectionMode="mergeMode ? 'multiple' : 'single'"
          filter
          filterMode="lenient"
          :filterBy="filterBy"
          :filterPlaceholder="t('ui.tags_page.filter_placeholder')"
          @node-select="selectTag"
          @input="onTreeFilterInput"
          class="tag-tree"
        >
          <template #default="{ node }">
            <span class="tag-node" @contextmenu.prevent.stop="openNodeMenu($event, node.key)">
              <span class="tag-dot" :style="{ background: node.data.color }" />
              <TagIconMark :icon="node.data.icon" />
              <span class="tag-text">
                <span class="tag-label" :title="node.label">{{ node.label }}</span>
                <span
                  v-if="nodeVia(node.data)"
                  class="tag-via"
                  :title="t('ui.tag_menu.via', { synonym: nodeVia(node.data) }).trim()"
                >{{ t('ui.tag_menu.via', { synonym: nodeVia(node.data) }) }}</span>
              </span>
              <!-- The tree item is named by its aria-label (the tag name), so the synonyms can travel
                   as hidden text here, like the count's wording, without changing that name. -->
              <template v-if="showsSynonyms(node.data)">
                <TagSynonymsInline :synonyms="node.data.synonyms" />
                <span class="p-hidden-accessible tag-synonyms-sr">{{
                  t('ui.tag_tree.synonyms_sr', { list: node.data.synonyms.join(', ') }) }}</span>
              </template>
              <!-- Direct, unlike the sidebar tree's number for a parent: the label says so, so the two
                   are not read as disagreeing (TEEDY-237). The treeitem's own name is the tag name
                   alone, so the wording travels as hidden text beside the number, not as aria-label. -->
              <span
                v-if="countsLoaded"
                class="tag-count"
                :title="t('ui.tags_page.direct_count', { count: docCount(node.key) })"
              ><span aria-hidden="true">{{ docCount(node.key) }}</span><span class="p-hidden-accessible">{{
                t('ui.tags_page.direct_count', { count: docCount(node.key) }) }}</span></span>
              <!-- The row affordance beside the right-click menu: a context menu has no touch
                   equivalent, so on a phone this button is the ONLY way to reach the action. -->
              <Button
                class="tag-delete-btn"
                icon="pi pi-trash"
                text
                rounded
                severity="danger"
                size="small"
                :disabled="!isDeletable(node.key)"
                :title="deleteHint(node.key)"
                :aria-label="deleteHint(node.key)"
                @click.stop="requestDelete(node.key)"
              />
            </span>
          </template>
        </Tree>
        <ErrorState v-else-if="isError" @retry="refetch()" />
        <div v-else class="empty-state">
          <i class="pi pi-tags" />
          <p>{{ t('ui.tags_page.no_tags') }}</p>
        </div>
      </template>
    </Card>

    <ContextMenu ref="nodeMenu" :model="nodeMenuItems" @hide="unbindNodeMenuDismiss" />

    <TagMergeDialog
      v-if="mergeDialogVisible"
      :tags="mergeSelection"
      @close="mergeDialogVisible = false"
      @merged="onMerged"
    />

    <!-- Unused-tag cleanup: preview first, delete only on the dialog's own confirm, then report. -->
    <Dialog
      v-model:visible="cleanupVisible"
      modal
      :header="t('ui.tags_page.cleanup_header')"
      class="tag-cleanup-dialog"
      :style="{ width: '34rem', maxWidth: '95vw' }"
    >
      <template v-if="cleanupResult">
        <div class="cleanup-result">
          <p class="cleanup-result-summary">
            {{ t('ui.tags_page.cleanup_result', { count: cleanupResult.tags.length }) }}
          </p>
          <ul class="cleanup-list">
            <li v-for="tag in cleanupResult.tags" :key="tag.id" class="cleanup-result-row">{{ tag.path }}</li>
          </ul>
          <p v-if="cleanupResult.blocked.length" class="cleanup-skipped">
            {{ t('ui.tags_page.deleted_skipped', {
              names: cleanupResult.blocked.map((tag) => tag.name).join(', '),
            }) }}
          </p>
        </div>
      </template>
      <template v-else>
        <p class="cleanup-intro">{{ t('ui.tags_page.cleanup_intro') }}</p>
        <div v-if="!cleanupRoots.length" class="cleanup-empty">{{ t('ui.tags_page.cleanup_none') }}</div>
        <ul v-else class="cleanup-list">
          <li v-for="root in cleanupRoots" :key="root.id" class="cleanup-row">
            <span class="cleanup-path">{{ root.path }}</span>
            <span v-if="descendantCount(root.id)" class="cleanup-extra">
              {{ t('ui.tags_page.cleanup_subtree_size', { count: descendantCount(root.id) }) }}
            </span>
          </li>
        </ul>
      </template>
      <template #footer>
        <Button
          class="cleanup-close-btn"
          :label="cleanupResult ? t('close') : t('cancel')"
          severity="secondary"
          outlined
          @click="cleanupVisible = false"
        />
        <Button
          v-if="!cleanupResult"
          class="cleanup-confirm-btn"
          :label="t('ui.tags_page.cleanup_confirm', { count: cleanupTotal })"
          icon="pi pi-trash"
          severity="danger"
          :disabled="!cleanupTotal || cleanupPending"
          :loading="cleanupPending"
          @click="runCleanup()"
        />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.tag-list-page {
  padding: 1.5rem;
  max-width: 700px;
}

.page-header {
  margin-bottom: 1.25rem;
}
.page-header h1 {
  margin: 0;
  font-size: 1.5rem;
  font-weight: 600;
}
.page-subtitle {
  margin: 0.2rem 0 0;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}

.section-title {
  margin: 0 0 0.75rem;
  font-size: 1rem;
  font-weight: 600;
}

.create-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
/* The submit button must hold its label width; the flex-1 Select beside it absorbs
   the horizontal squeeze. Without this the button shrinks below its content on a
   narrow row and clips its label (e.g. German "Erstellen" -> "Erste"). The Select
   needs min-width:0 to shrink below its intrinsic content width (a flex item defaults
   to min-width:auto) so the row itself never overflows the narrow viewport. */
.create-row :deep(.p-button) {
  flex-shrink: 0;
}
.create-row :deep(.p-select) {
  min-width: 0;
}

/* The icon field between the two rows (#324). It brings its own label, so it gets the spacing
   the form fields have rather than the tighter row gap. */
.create-icon {
  margin-top: 1rem;
  margin-bottom: 1rem;
}

/* The way into the full form, on its own row so the compact row above keeps holding exactly
   one button — the one #86's geometry gate measures. */
.create-more {
  margin-top: 0.5rem;
}
.create-more :deep(.p-button) {
  padding-inline: 0;
}

.create-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-top: 1.25rem;
}
.create-actions :deep(.p-button) {
  flex-shrink: 0;
}

.tag-new-error {
  margin-top: 1rem;
  font-size: 0.8125rem;
}

.tag-tree :deep(.p-tree) {
  border: none;
  padding: 0;
  background: transparent;
}

.tag-node {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.125rem 0;
  cursor: pointer;
  /* Never wider than its row; see .tag-via for what gives way. */
  min-width: 0;
  max-width: 100%;
}

.tag-dot {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  flex-shrink: 0;
  border: 1px solid var(--p-content-border-color);
}

/* The name and its "(via …)" note shrink as one, so the order in which they give way can be
   set between the two of them (see .tag-via). */
.tag-text {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex: 0 1 auto;
  min-width: 0;
}

.tag-label {
  font-size: 0.875rem;
  /* A name has no spaces to wrap at and may be 36 characters: unshrinkable, it would push the
     delete button out of a phone's row. It gives way last (see .tag-via), cut with an ellipsis,
     the whole name in its tooltip. */
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Mirrors the facet panel's count badge (TagTreePanel .tag-count) so the same
   number reads the same way in both trees. */
.tag-count {
  font-size: 0.6875rem;
  color: var(--p-text-muted-color);
  background: var(--p-content-hover-background);
  padding: 0.0625rem 0.375rem;
  border-radius: 10px;
  min-width: 1.25rem;
  text-align: center;
  flex-shrink: 0;
}

.tree-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}

.merge-hint {
  margin-right: auto;
  color: var(--p-text-muted-color);
  font-size: 0.875rem;
}

.tree-synonym-toggle {
  margin-right: auto;
}

/* The node never outgrows its row: what gives way first is the synonym list, then the "(via …)"
   note down to a stub that still says "(via …", then the name down to about seven letters (3rem),
   then the stub, and only then the rest of the name — all ellipsised, full text in their
   tooltips — so the delete button keeps its place and size even on a phone. */
/* The Tree's own label wrapper is a flex item of the row and would otherwise refuse to be
   narrower than the node's unbroken text. */
.tag-tree :deep(.p-tree-node-label) {
  min-width: 0;
}

.tag-node .tag-synonyms {
  flex: 0 10000 auto;
}

/* Beside a note, the name stops where the note keeps its stub (3.5em of the note's 0.75rem =
   2.625rem, plus the gap) — but never below 3rem: past that point it is the stub that goes. */
.tag-text:has(> .tag-via) > .tag-label {
  max-width: max(3rem, 100% - 2.625rem - 0.5rem);
}

.tag-via {
  flex: 0 1000 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
  white-space: nowrap;
}

/* The row action sits at the trailing edge of the node and keeps its size whatever the label
   does; a shrunk icon button is a mis-click hazard on a destructive action. */
.tag-delete-btn {
  flex-shrink: 0;
  margin-left: 0.125rem;
}
.tag-node :deep(.p-button.tag-delete-btn) {
  width: 1.75rem;
  height: 1.75rem;
}

.cleanup-intro {
  margin: 0 0 0.75rem;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}

.cleanup-list {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 18rem;
  overflow-y: auto;
}

.cleanup-row,
.cleanup-result-row {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  padding: 0.3125rem 0;
  border-bottom: 1px solid var(--p-content-border-color);
  font-size: 0.875rem;
}
.cleanup-row:last-child,
.cleanup-result-row:last-child {
  border-bottom: none;
}

.cleanup-extra {
  font-size: 0.6875rem;
  color: var(--p-text-muted-color);
  white-space: nowrap;
}

/* The kept-tags line is a warning, not a failure: the sweep did run. */
.cleanup-skipped {
  margin: 0.75rem 0 0;
  font-size: 0.8125rem;
  color: var(--p-orange-500, var(--p-text-muted-color));
}

.cleanup-empty,
.cleanup-result-summary {
  margin: 0 0 0.5rem;
  font-size: 0.875rem;
  color: var(--p-text-muted-color);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 2rem;
  color: var(--p-text-muted-color);
}
.empty-state i {
  font-size: 2.5rem;
  margin-bottom: 0.75rem;
}
.empty-state p {
  margin: 0;
}
</style>
