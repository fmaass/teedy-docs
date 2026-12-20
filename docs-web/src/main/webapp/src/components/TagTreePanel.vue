<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { type Tag } from '../api/tag'
import type { FacetNodeData, FacetTreeNodeData, OverflowNodeData } from '../composables/useCoOccurrenceTree'
import Tree from 'primevue/tree'
import SelectButton from 'primevue/selectbutton'
import TagIconMark from './TagIconMark.vue'
import TagSynonymsInline from './TagSynonymsInline.vue'
import SynonymToggle from './SynonymToggle.vue'
import { useTreeFilterExpansion } from '../composables/useTreeFilterExpansion'
import { useSynonymVisibility } from '../composables/useSynonymVisibility'
import { synonymTreeHit } from '../utils/tagSynonyms'

const { t } = useI18n()

interface TagTreeNode {
  key: string
  label: string
  // Tree/facet nodes carry a tag; facet trees additionally emit a terminal
  // overflow node whose data is the discriminated overflow shape.
  data: FacetTreeNodeData
  children: TagTreeNode[]
}

/** Discriminate the overflow node without extending the "__" key heuristic. */
function isOverflowNode(node: { data?: unknown }): node is { data: OverflowNodeData } {
  return !!node.data && (node.data as { kind?: string }).kind === 'overflow'
}

interface ModeOption {
  label: string
  value: 'and' | 'or'
}

const props = defineProps<{
  tagMode: 'and' | 'or'
  modeOptions: ModeOption[]
  tagTreeNodes: TagTreeNode[]
  expandedKeys: Record<string, boolean>
  selectedTagIds: Set<string>
  excludedTagIds: Set<string>
  tagCounts: Record<string, number>
  // Distinct documents per tag across its whole subtree, from the same answer as tagCounts.
  subtreeCounts?: Record<string, number>
  viewMode?: 'tree' | 'facets'
}>()

const emit = defineEmits<{
  'update:tagMode': [value: 'and' | 'or']
  'update:viewMode': [value: 'tree' | 'facets']
  selectTag: [tagId: string]
}>()

const viewModeOptions = computed(() => [
  { label: t('ui.tree_view'), value: 'tree' },
  { label: t('ui.facets_view'), value: 'facets' },
])

// The Tree owns expansion locally (so a hand-opened branch and the search's forced
// expansion can coexist) and takes the store's expansion as a base whenever it changes.
const localExpanded = ref<Record<string, boolean>>({ ...props.expandedKeys })
const { onTreeFilterInput, setBaseExpandedKeys, endSearch, filterBy, query } = useTreeFilterExpansion(
  localExpanded,
  () => props.tagTreeNodes,
)

// One watcher for both, so a mode switch (which swaps nodes, expansion and mode in one tick)
// is seen as a switch and never as a mere expansion update. The Tree is keyed on the mode, so
// its filter box comes back empty; the search ends with it, adopting the new mode's expansion.
watch(
  () => [props.viewMode, props.expandedKeys] as const,
  ([mode, keys], [oldMode]) => {
    if (mode !== oldMode) endSearch(keys)
    else setBaseExpandedKeys(keys)
  },
)

// Facets children are co-occurrences, not sub-tags: a name filter there would mean
// something different, so search is a tree-mode feature.
const searchable = computed(() => props.viewMode !== 'facets' && props.tagTreeNodes.length > 0)

// Synonyms (#322). The switch is offered only when there is something for it to switch.
const { visible: synonymsVisible } = useSynonymVisibility()
const hasSynonyms = computed(() => {
  const walk = (list: TagTreeNode[]): boolean =>
    list.some((node) => nodeSynonyms(node).length > 0 || walk(node.children ?? []))
  return walk(props.tagTreeNodes)
})

function nodeSynonyms(node: { data?: unknown }): string[] {
  if (isOverflowNode(node)) return []
  return (node.data as Tag | undefined)?.synonyms ?? []
}

function showsSynonyms(node: { data?: unknown }): boolean {
  return synonymsVisible.value && nodeSynonyms(node).length > 0
}

// Shown whether or not synonyms are: a node found by a word that is not its name must say why.
function nodeVia(node: { data?: unknown }): string | null {
  if (!searchable.value || !query.value.trim() || isOverflowNode(node)) return null
  return synonymTreeHit(node.data as Tag, query.value)
}

// The synonyms are the node's DESCRIPTION, not part of its name: the description element sits
// outside the node, which takes its name from its content. A per-panel prefix keeps ids unique
// while the sidebar and its mobile-drawer copy are both mounted.
const idPrefix = useId()
function synonymsDescId(key: string): string {
  return `${idPrefix}-syn-${key}`
}

function nodeTagId(key: string): string {
  const idx = key.indexOf('__')
  return idx >= 0 ? key.slice(idx + 2) : key
}

function getNodeCount(node: any): number | undefined {
  if (node.key?.includes('__')) {
    return node.data?.coCount
  }
  // A tree-mode parent shows how many documents a click on it lists: the distinct
  // documents of its whole subtree, so a parent of used-but-nested tags is never blank
  // (#66). Adding up the per-tag counts would count a document tagged with the parent
  // AND a child twice (TEEDY-237). A whole unused subtree has no entry, hence no badge.
  // Facets-view children are co-occurrences, not sub-tags, so a root there keeps its own.
  if (node.children?.length && props.viewMode !== 'facets') {
    const total = props.subtreeCounts?.[node.key] ?? 0
    return total > 0 ? total : undefined
  }
  return props.tagCounts[node.key]
}
</script>

<template>
  <div class="panel-controls">
    <SelectButton
      v-if="viewMode !== undefined"
      :model-value="viewMode"
      :options="viewModeOptions"
      optionLabel="label"
      optionValue="value"
      :allowEmpty="false"
      class="mode-toggle-sm"
      @update:model-value="(v: string) => emit('update:viewMode', v as 'tree' | 'facets')"
    />
    <SelectButton
      :model-value="tagMode"
      :options="modeOptions"
      optionLabel="label"
      optionValue="value"
      :allowEmpty="false"
      class="mode-toggle-sm"
      @update:model-value="(value) => emit('update:tagMode', value as 'and' | 'or')"
    />
  </div>
  <SynonymToggle v-if="hasSynonyms" class="panel-synonym-toggle" />
  <div class="panel-tree">
    <!-- Keyed on the mode: PrimeVue applies a typed query even with filter off, so a tree-mode
         query carried into facets would silently hide facet nodes. filterMode "lenient" keeps
         a matched parent's whole subtree and a matched child's ancestor chain (#279). -->
    <Tree
      :key="viewMode"
      :value="tagTreeNodes"
      v-model:expandedKeys="localExpanded"
      :filter="searchable"
      filterMode="lenient"
      :filterBy="filterBy"
      :filterPlaceholder="t('ui.tags_page.filter_placeholder')"
      :pt="{
        pcFilterInput: { root: { 'aria-label': t('ui.tags_page.filter_placeholder') } },
        nodeToggleButton: { 'aria-label': t('ui.tag_tree.toggle_branch') },
      }"
      class="tag-tree"
      @input="onTreeFilterInput"
    >
      <template v-if="tagTreeNodes.length" #empty>
        <span class="meta-text">{{ t('ui.tag_filter_no_match') }}</span>
      </template>
      <template #default="{ node }">
        <!-- Terminal "…and K more" overflow node (#12): NON-interactive. No
             button role, no tabindex, no aria-pressed, no activation handlers —
             its key is not a real tag id and must never reach tagFilter. -->
        <div v-if="isOverflowNode(node)" class="tag-tree-node tag-overflow">
          <span class="tag-name tag-overflow-label">
            {{ t('ui.facets_overflow', { count: (node.data as OverflowNodeData).hiddenCount }) }}
          </span>
        </div>
        <div
          v-else
          class="tag-tree-node"
          :class="{
            'tag-active': selectedTagIds.has(nodeTagId(node.key)),
            'tag-excluded': excludedTagIds.has(nodeTagId(node.key)),
            'tag-dimmed': !selectedTagIds.has(nodeTagId(node.key)) && !excludedTagIds.has(nodeTagId(node.key)) && selectedTagIds.size > 0 && !((getNodeCount(node) ?? 0) > 0),
            'tag-tree-node-fit': showsSynonyms(node) || nodeVia(node),
          }"
          role="button"
          tabindex="0"
          :aria-pressed="selectedTagIds.has(nodeTagId(node.key))"
          :aria-describedby="showsSynonyms(node) ? synonymsDescId(node.key) : undefined"
          @click.stop="emit('selectTag', node.key)"
          @keydown.enter.stop="emit('selectTag', node.key)"
          @keydown.space.prevent="emit('selectTag', node.key)"
        >
          <i v-if="selectedTagIds.has(nodeTagId(node.key))" class="pi pi-check-circle state-icon include" />
          <i v-else-if="excludedTagIds.has(nodeTagId(node.key))" class="pi pi-minus-circle state-icon exclude" />
          <span class="tag-dot" :style="{ background: node.data.color }" />
          <!-- #287. Renders nothing at all for a tag with no icon — this panel is inside the
               document-list screenshot the standing visual gate compares. -->
          <TagIconMark :icon="(node.data as FacetNodeData).icon" />
          <span
            class="tag-name"
            :class="{ 'tag-name-fit': showsSynonyms(node) || nodeVia(node) }"
          >{{ node.label }}</span>
          <span
            v-if="nodeVia(node)"
            class="tag-via"
            :title="t('ui.tag_menu.via', { synonym: nodeVia(node) }).trim()"
          >{{ t('ui.tag_menu.via', { synonym: nodeVia(node) }) }}</span>
          <TagSynonymsInline v-if="showsSynonyms(node)" :synonyms="nodeSynonyms(node)" />
          <span class="tag-count" v-if="getNodeCount(node) != null">
            {{ getNodeCount(node) }}
          </span>
        </div>
        <span
          v-if="showsSynonyms(node)"
          :id="synonymsDescId(node.key)"
          class="p-hidden-accessible tag-synonyms-sr"
        >{{ t('ui.tag_tree.synonyms_sr', { list: nodeSynonyms(node).join(', ') }) }}</span>
      </template>
    </Tree>
    <div v-if="!tagTreeNodes.length" class="tag-empty">
      <span class="meta-text">{{ t('document.no_tags') }}</span>
    </div>
  </div>
</template>

<style scoped>
.panel-controls {
  padding: 0 0.75rem 0.5rem;
  display: flex;
  gap: 0.375rem;
  flex-shrink: 0;
}

.mode-toggle-sm :deep(.p-selectbutton) {
  height: 1.75rem;
}

.mode-toggle-sm :deep(.p-togglebutton) {
  padding: 0.125rem 0.5rem;
  font-size: 0.6875rem;
  font-weight: 600;
}


.panel-tree {
  flex: 1;
  overflow-y: auto;
  padding: 0 0.25rem 0.5rem;
}

.tag-tree :deep(.p-tree) {
  border: none;
  padding: 0;
  background: transparent;
}

/* .panel-tree is the scroll container: keep the search box reachable over a long tree. */
.tag-tree :deep(.p-tree-filter) {
  position: sticky;
  top: 0;
  z-index: 1;
  margin-bottom: 0.25rem;
  background: var(--p-content-background);
}

.tag-tree :deep(.p-tree-filter-input) {
  width: 100%;
  padding-block: 0.25rem;
  font-size: 0.8125rem;
}

/* Below 16px iOS Safari zooms the page when the box takes focus. */
@media (max-width: 1024px) {
  .tag-tree :deep(.p-tree-filter-input) {
    font-size: 1rem;
  }
}

.tag-tree :deep(.p-tree-node-content) {
  padding: 0.125rem 0;
}

.tag-tree-node {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.8125rem;
  cursor: pointer;
  padding: 0.25rem 0.5rem;
  border-radius: 4px;
  transition: background 0.12s;
  width: 100%;
}

.tag-tree-node:hover { background: var(--p-content-hover-background); }

.tag-tree-node.tag-active {
  background: color-mix(in srgb, var(--p-primary-color) 15%, transparent);
  font-weight: 600;
}

.tag-tree-node.tag-excluded {
  background: color-mix(in srgb, var(--teedy-danger) 10%, transparent);
  text-decoration: line-through;
  opacity: 0.7;
}

.tag-tree-node.tag-dimmed { opacity: 0.4; }

.tag-tree-node.tag-overflow {
  cursor: default;
  font-style: italic;
  color: var(--p-text-muted-color);
  font-size: 0.75rem;
}

.tag-tree-node.tag-overflow:hover { background: transparent; }

.tag-overflow-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.state-icon { font-size: 0.75rem; flex-shrink: 0; }
.state-icon.include { color: var(--p-primary-color); }
.state-icon.exclude { color: var(--teedy-danger); }

.tag-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
}

.tag-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The Tree wraps each node in a label element that is a flex item of the row, so by default
   neither it nor the node can be narrower than the node's unbroken text — and with synonyms or a
   "(via …)" note that text outgrows the panel. Only such nodes get the permission to shrink, so a
   node without either lays out exactly as before. */
.tag-tree :deep(.p-tree-node-label:has(> .tag-tree-node-fit)),
.tag-tree-node.tag-tree-node-fit {
  min-width: 0;
}

.tag-name.tag-name-fit {
  flex: 0 1 auto;
}

/* Fills the room the name leaves and is the first thing to give it up, down to nothing. */
.tag-tree-node .tag-synonyms {
  flex: 1 1 0;
}

/* A synonym can be as long as a name (36 characters): in a narrow panel the note gives way to the
   name — it is the one that ellipsises, its full text in the tooltip — down to a stub that still
   says "(via …", rather than pushing the name, or the row, out of the panel. */
.tag-via {
  flex: 0 1000 auto;
  min-width: 3.5em;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-right: auto;
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
  white-space: nowrap;
}

.panel-synonym-toggle {
  padding: 0 0.75rem 0.5rem;
  flex-shrink: 0;
}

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

.tag-empty {
  padding: 1rem;
  text-align: center;
}

.meta-text {
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}

/* In the new shell no row is faded, because that fades its text as well. An excluded tag is still told
   apart by its icon, the line through it and its background; a tag without a match by a ring instead of a
   dot and a count without a background. */
:global(.new-shell .tag-tree-node:is(.tag-excluded, .tag-dimmed)) {
  opacity: 1;
}
:global(.new-shell .tag-tree-node .tag-count) {
  color: var(--p-text-color);
}
:global(.new-shell .tag-tree-node.tag-dimmed:not(:hover)) {
  color: var(--p-text-muted-color);
}
:global(.new-shell .tag-tree-node.tag-dimmed .tag-count) {
  background: transparent;
  color: inherit;
}
:global(.new-shell .tag-tree-node.tag-dimmed .tag-dot) {
  /* Any opaque colour: a mask takes over its opacity only. */
  mask: radial-gradient(closest-side, transparent 60%, var(--p-text-color) 65%);
}
/* Muted text is readable on the plain background only. */
:global(.new-shell .tag-tree-node:is(:hover, .tag-active, .tag-excluded) :is(.tag-synonyms, .tag-via)) {
  color: var(--p-text-color);
}
</style>
