<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import AutoComplete from 'primevue/autocomplete'
import Button from 'primevue/button'
import Popover from 'primevue/popover'
import Select from 'primevue/select'
import SearchHelpContent from '../../components/SearchHelpContent.vue'
import type { DocumentRelations } from './useDocumentRelations'

const props = defineProps<{
  // The view's controller for the links. One object for the life of the view.
  relations: DocumentRelations
  writable: boolean
}>()

const { t } = useI18n()

const {
  outgoingRelations,
  incomingRelations,
  showRelationSort,
  relationSortKey,
  relationSortOptions,
  relationSearchResults,
  selectedRelationTarget,
  savingRelation,
  completeRelationSearch,
  handleAddRelation,
  handleSwapRelation,
  confirmRemoveRelation,
} = props.relations

// The relation typeahead runs the query through `GET /document/list`, so it accepts the FULL
// search syntax the main search bar documents — `tag:`, `by:`, `after:` and the rest (#309).
// Nothing on the row said so, hence the same help popover the search bar offers, sharing its body
// component so the operator list has one source.
const relationHelpPanel = ref<InstanceType<typeof Popover> | null>(null)
function toggleRelationHelp(event: Event) {
  relationHelpPanel.value?.toggle(event)
}
</script>

<template>
  <div
    v-if="outgoingRelations.length || incomingRelations.length || writable"
    class="doc-relations"
  >
    <div class="doc-relations-header">
      <h3 class="doc-relations-heading">{{ t('ui.relations.title') }}</h3>
      <!-- One control for BOTH groups: the two lists are two halves of one set of linked
           documents, and offering a sort per direction would be two ways to say one thing. -->
      <Select
        v-if="showRelationSort"
        v-model="relationSortKey"
        :options="relationSortOptions"
        optionLabel="label"
        optionValue="value"
        size="small"
        class="relation-sort-select"
        data-testid="relation-sort"
        :aria-label="t('ui.relations.sort_label')"
      />
    </div>

    <!-- Outgoing: this document links to these (removable). -->
    <div v-if="outgoingRelations.length" class="relation-group">
      <p class="relation-group-label">{{ t('ui.relations.links_to') }}</p>
      <div class="relation-list">
        <div v-for="relation in outgoingRelations" :key="relation.id" class="relation-row">
          <i class="pi pi-arrow-right relation-dir-icon" aria-hidden="true" />
          <router-link
            :to="{ name: 'document-view-content', params: { id: relation.id } }"
            class="relation-link"
          >
            {{ relation.title }}
          </router-link>
          <Button
            v-if="writable"
            icon="pi pi-arrow-right-arrow-left"
            text
            rounded
            size="small"
            :loading="savingRelation"
            @click="handleSwapRelation(relation)"
            v-tooltip="t('ui.relations.swap')"
            :aria-label="t('ui.relations.swap')"
          />
          <Button
            v-if="writable"
            icon="pi pi-times"
            text
            rounded
            size="small"
            severity="danger"
            :loading="savingRelation"
            @click="confirmRemoveRelation(relation)"
            v-tooltip="t('ui.relations.remove')"
            :aria-label="t('ui.relations.remove')"
          />
        </div>
      </div>
    </div>

    <!-- Incoming: other documents link here. The relation is owned by the source document, so it
         still has no remove control — but it CAN be reversed from here (#191), which brings it
         onto this document's outgoing list. -->
    <div v-if="incomingRelations.length" class="relation-group">
      <p class="relation-group-label">{{ t('ui.relations.linked_from') }}</p>
      <div class="relation-list">
        <div v-for="relation in incomingRelations" :key="relation.id" class="relation-row">
          <i class="pi pi-arrow-left relation-dir-icon" aria-hidden="true" />
          <router-link
            :to="{ name: 'document-view-content', params: { id: relation.id } }"
            class="relation-link"
            v-tooltip="t('ui.relations.remove_from_source', { title: relation.title })"
          >
            {{ relation.title }}
          </router-link>
          <Button
            v-if="writable"
            icon="pi pi-arrow-right-arrow-left"
            text
            rounded
            size="small"
            :loading="savingRelation"
            @click="handleSwapRelation(relation)"
            v-tooltip="t('ui.relations.swap')"
            :aria-label="t('ui.relations.swap')"
          />
        </div>
      </div>
    </div>

    <!-- Add an outgoing relation. Writable-only. -->
    <div v-if="writable" class="relation-add">
      <AutoComplete
        v-model="selectedRelationTarget"
        :suggestions="relationSearchResults"
        optionLabel="title"
        forceSelection
        fluid
        size="small"
        class="relation-add-autocomplete"
        :placeholder="t('ui.relations.search_placeholder')"
        @complete="completeRelationSearch"
      >
        <template #option="{ option }">
          <div class="relation-search-result">
            <i class="pi pi-file" aria-hidden="true" />
            <span>{{ option.title }}</span>
          </div>
        </template>
      </AutoComplete>
      <Button
        icon="pi pi-question-circle"
        text
        rounded
        size="small"
        severity="secondary"
        data-testid="relation-search-help"
        :aria-label="t('document.search_help.title')"
        @click="toggleRelationHelp"
      />
      <Button
        :label="t('add')"
        icon="pi pi-plus"
        size="small"
        :disabled="!selectedRelationTarget"
        :loading="savingRelation"
        @click="handleAddRelation"
      />
      <Popover ref="relationHelpPanel" class="relation-add-help">
        <SearchHelpContent />
      </Popover>
    </div>
  </div>
</template>

<style scoped>
.doc-relations {
  margin: 0 0 var(--teedy-space-xl);
}
/* Mirrors the view's .file-panel-header: heading left, compact control right, wrapping onto its
   own line on a narrow viewport rather than squeezing the title. With no control rendered the row
   is the heading alone, so its bottom margin is kept HERE and the flex row adds nothing. */
.doc-relations-header {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-md);
  flex-wrap: wrap;
}
.doc-relations-heading {
  margin: 0 auto var(--teedy-document-heading-gap) 0;
  font-size: var(--teedy-font-size-lg);
  font-weight: 600;
}
.relation-sort-select {
  margin-bottom: var(--teedy-document-heading-gap);
  max-width: 13rem;
}
.relation-group {
  margin-bottom: var(--teedy-space-md);
}
.relation-group-label {
  margin: 0 0 var(--teedy-document-label-gap);
  font-size: var(--teedy-font-size-xs);
  font-weight: 500;
  color: var(--p-text-muted-color);
  text-transform: uppercase;
  letter-spacing: 0.02em;
}
.relation-list {
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--teedy-radius-lg);
  overflow: hidden;
}
.relation-row {
  display: flex;
  align-items: center;
  gap: var(--teedy-document-heading-gap);
  padding: var(--teedy-space-sm) var(--teedy-space-md);
  border-bottom: 1px solid var(--p-content-border-color);
}
.relation-row:last-child {
  border-bottom: none;
}
.relation-dir-icon {
  color: var(--p-text-muted-color);
  font-size: var(--teedy-document-relation-icon-size);
  flex-shrink: 0;
}
.relation-link {
  flex: 1;
  min-width: 0;
  font-size: var(--teedy-font-size-md);
  color: var(--p-text-color);
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.relation-link:hover {
  color: var(--teedy-brand);
  text-decoration: underline;
}
.relation-add {
  display: flex;
  gap: var(--teedy-space-sm);
  align-items: flex-start;
  margin-top: var(--teedy-space-sm);
}
.relation-add-autocomplete {
  flex: 1;
  /* Without this the flex item's automatic minimum size is the input's own intrinsic width, which
     would push the Add button out of a narrow column instead of letting the field shrink. */
  min-width: 0;
}
.relation-search-result {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-sm);
  width: 100%;
  font-size: var(--teedy-font-size-md);
}
</style>
