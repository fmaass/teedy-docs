<script setup lang="ts">
import { useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth'
import { useTagFilterStore } from '../../stores/tagFilter'
import { destination, newShellSettingsSections } from '../../constants/navigation'
import { useShellNavigation } from '../../composables/useShell'
import { useShellPlaces } from '../../composables/useNewShell'
import TagTreePanel from '../../components/TagTreePanel.vue'
import ShellNavLink from './ShellNavLink.vue'
import ShellSavedFilters from './ShellSavedFilters.vue'

// The navigation itself, the same in the side panel and in the drawer. `navigate` tells a container
// that covers the page that the user has chosen something and wants to see it.
const emit = defineEmits<{ navigate: []; about: [] }>()

const { t } = useI18n()
const auth = useAuthStore()
const tf = useTagFilterStore()
const { modeOptions, footerLinks, appVersion } = useShellNavigation()
const { places, current, inSettings, inTags } = useShellPlaces()
const headingId = useId()
const tags = destination('tags')

function selectTag(tagId: string) {
  tf.toggleTag(tagId)
  emit('navigate')
}
</script>

<template>
  <div class="shell-navigation">
    <nav class="panel-middle" :aria-label="t('ui.nav.primary')">
      <ShellNavLink v-bind="places.documents" @click="emit('navigate')" />

      <ShellSavedFilters @navigate="emit('navigate')" />

      <div class="panel-tags" :class="{ open: !inTags && !inSettings }">
        <div class="panel-tags-head">
          <span :id="headingId" class="panel-heading">{{ t(tags.labelKey) }}</span>
          <ShellNavLink v-bind="places.tags" class="panel-tags-manage" @click="emit('navigate')" />
        </div>
        <!-- Not beside the tag management, which shows the same tags as a tree to edit. -->
        <div v-if="!inTags && !inSettings" role="group" :aria-labelledby="headingId" class="panel-tags-tree">
          <TagTreePanel
            :tag-mode="tf.tagMode"
            :mode-options="modeOptions"
            :tag-tree-nodes="tf.activeTreeNodes"
            :expanded-keys="tf.activeExpandedKeys"
            :selected-tag-ids="tf.selectedTagIds"
            :excluded-tag-ids="tf.excludedTagIds"
            :tag-counts="tf.tagCounts"
            :subtree-counts="tf.subtreeCounts"
            :view-mode="tf.viewMode"
            @update:tag-mode="tf.tagMode = $event"
            @update:view-mode="tf.viewMode = $event"
            @select-tag="selectTag"
          />
        </div>
      </div>

      <ShellNavLink
        v-for="place in [places.trash, places.history, places.settings]"
        :key="place.control"
        v-bind="place"
        @click="emit('navigate')"
      />
      <div v-if="inSettings" class="panel-settings">
        <template v-for="section in newShellSettingsSections(auth.isAdmin)" :key="section.key">
          <div :id="`${headingId}-${section.key}`" class="panel-heading">{{ t(section.labelKey) }}</div>
          <ul :aria-labelledby="`${headingId}-${section.key}`" class="panel-settings-list">
            <li v-for="item in section.destinations" :key="item.key">
              <ShellNavLink
                v-if="item.routeName"
                :to="{ name: item.routeName }"
                :icon="item.icon"
                :label="t(item.labelKey)"
                :current="current(item.routeName)"
                @click="emit('navigate')"
              />
              <ShellNavLink
                v-else
                :icon="item.icon"
                :label="t(item.labelKey)"
                aria-haspopup="dialog"
                @click="emit('about')"
              />
            </li>
          </ul>
        </template>
      </div>
    </nav>

    <div v-if="appVersion || footerLinks.length" class="panel-footer">
      <div v-if="footerLinks.length" class="footer-external-links">
        <a
          v-for="(link, index) in footerLinks"
          :key="index"
          :href="link.url"
          class="footer-external-link"
          target="_blank"
          rel="noopener noreferrer"
          @click="emit('navigate')"
        >{{ link.label }}</a>
      </div>
      <div v-if="appVersion" class="panel-footer-version">{{ `v${appVersion}` }}</div>
    </div>
  </div>
</template>

<style scoped>
.shell-navigation {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Scrolls by itself when a short window cannot hold the settings sections, so that their last entries
   stay reachable above the pinned footer. Where the tag tree is open it has a scroller of its own, and
   only a very short window leaves anything here to scroll. */
.panel-middle {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0 var(--teedy-space-sm) var(--teedy-space-sm);
  overflow-x: hidden;
  overflow-y: auto;
}

.panel-heading {
  min-width: 0;
  padding: var(--teedy-space-xs) var(--teedy-space-sm);
  font-size: var(--teedy-font-size-xs);
  font-weight: 600;
  color: var(--p-text-muted-color);
}

.panel-tags {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
}
/* Takes the room the other entries leave, but never less than a few tags. */
.panel-tags.open {
  flex: 1 0 0;
  min-height: 9rem;
}
.panel-tags-head {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--teedy-space-sm);
}
.panel-tags-manage {
  flex-shrink: 1;
}
.panel-tags-tree {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* Two pairs of switches do not fit beside each other in a narrow panel with longer words. */
.panel-tags-tree :deep(.panel-controls) {
  flex-wrap: wrap;
  padding-inline: var(--teedy-space-sm);
}

.panel-settings {
  flex-shrink: 0;
  padding-left: var(--teedy-space-md);
}
.panel-settings .panel-heading {
  padding-top: var(--teedy-space-sm);
}
.panel-settings-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.panel-footer {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: var(--teedy-space-xs);
  padding: var(--teedy-space-sm) var(--teedy-space-lg);
  border-top: 1px solid var(--p-content-border-color);
}
.panel-footer-version {
  font-size: var(--teedy-font-size-xs);
  color: var(--p-text-muted-color);
  font-variant-numeric: tabular-nums;
}
.footer-external-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--teedy-space-xs) var(--teedy-space-md);
}
.footer-external-link {
  font-size: var(--teedy-font-size-xs);
  color: var(--p-text-muted-color);
  text-decoration: none;
}
.footer-external-link:hover {
  color: var(--p-text-color);
  text-decoration: underline;
}
</style>
