<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth'
import { useTagFilterStore } from '../../stores/tagFilter'
import { useShellNavigation } from '../../composables/useShell'
import AdminNavPanel from '../../components/AdminNavPanel.vue'
import TagTreePanel from '../../components/TagTreePanel.vue'

// The navigation itself, the same in the side panel and in the drawer. `navigate` tells a container
// that covers the page that the user has chosen something and wants to see it.
const emit = defineEmits<{ navigate: [] }>()

const route = useRoute()
const { t } = useI18n()
const auth = useAuthStore()
const tf = useTagFilterStore()
const { modeOptions, footerLinks, appVersion, isAdminContext, footerNavItems } = useShellNavigation()

function selectTag(tagId: string) {
  tf.toggleTag(tagId)
  emit('navigate')
}

function backToDocuments() {
  tf.navigateToDocuments()
  emit('navigate')
}
</script>

<template>
  <div class="shell-navigation">
    <div class="panel-middle">
      <TagTreePanel
        v-if="!isAdminContext"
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
      <AdminNavPanel
        v-else
        :mode="route.path.startsWith('/tag') ? 'tag' : 'settings'"
        :is-admin="auth.isAdmin"
        :current-route-name="route.name"
        @back="backToDocuments"
        @navigate="emit('navigate')"
      />
    </div>

    <div class="panel-footer">
      <div v-if="appVersion && isAdminContext" class="panel-footer-version">{{ `v${appVersion}` }}</div>
      <nav class="panel-footer-nav" :aria-label="t('ui.nav.primary')">
        <router-link
          v-for="item in footerNavItems"
          :key="item.key"
          :to="{ name: item.routeName }"
          class="footer-link"
          :class="{ active: item.active }"
          :aria-current="item.current"
          @click="emit('navigate')"
        >
          <i :class="item.icon" />
          <span>{{ item.label }}</span>
        </router-link>
      </nav>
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

/* Scrolls by itself when a short window cannot hold the settings menu, so that its last entries stay
   reachable above the pinned footer. The tag tree has a scroller of its own and leaves nothing here
   to scroll. */
.panel-middle {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-x: hidden;
  overflow-y: auto;
}

.panel-footer {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: var(--teedy-space-xs);
  padding: var(--teedy-space-sm) var(--teedy-space-md);
  border-top: 1px solid var(--p-content-border-color);
}

.panel-footer-nav {
  display: flex;
  flex-direction: column;
  gap: var(--teedy-space-xs);
}

.panel-footer-version {
  padding: 0 var(--teedy-space-sm);
  font-size: var(--teedy-font-size-xs);
  color: var(--p-text-muted-color);
  font-variant-numeric: tabular-nums;
}

.footer-link {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-sm);
  padding: var(--teedy-space-xs) var(--teedy-space-sm);
  border-radius: var(--teedy-radius-sm);
  font-size: var(--teedy-font-size-sm);
  color: var(--p-text-muted-color);
  text-decoration: none;
  transition: background var(--teedy-duration-sm), color var(--teedy-duration-sm);
}
.footer-link:hover {
  background: var(--p-content-hover-background);
  color: var(--p-text-color);
  text-decoration: none;
}
.footer-link.active {
  color: var(--p-primary-color);
  font-weight: 600;
}
.footer-link i {
  width: 1.125rem;
  font-size: var(--teedy-font-size-md);
  text-align: center;
}

.footer-external-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--teedy-space-xs) var(--teedy-space-md);
  padding: var(--teedy-space-xs) var(--teedy-space-sm) 0;
  border-top: 1px solid var(--p-content-border-color);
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
