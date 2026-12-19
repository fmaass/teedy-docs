<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../stores/auth'
import { useTagFilterStore } from '../stores/tagFilter'
import { useResizablePanel } from '../composables/useResizablePanel'
import { useAppInfo } from '../composables/useAppInfo'
import { useBrand } from '../composables/useThemeBranding'
import { destination } from '../constants/navigation'
import AppHeader from '../components/AppHeader.vue'
import DefaultPasswordBanner from '../components/DefaultPasswordBanner.vue'
import AdminNavPanel from '../components/AdminNavPanel.vue'
import TagTreePanel from '../components/TagTreePanel.vue'
import Button from 'primevue/button'
import Drawer from 'primevue/drawer'

const router = useRouter()
const route = useRoute()
const { t } = useI18n()
const auth = useAuthStore()
const tf = useTagFilterStore()

const modeOptions = computed<Array<{ label: string; value: 'and' | 'or' }>>(() => [
  { label: t('ui.mode_and'), value: 'and' },
  { label: t('ui.mode_or'), value: 'or' },
])

// Configurable footer/imprint links (public chrome). Empty by default so the footer
// renders today's exact chrome (nothing) when none are configured.
const { data: appInfo } = useAppInfo()
const footerLinks = computed(() => appInfo.value?.footer_links ?? [])
// #62: running app version, shown as a muted label directly above the two
// footer nav links (Manage Tags / Settings) in the settings/tag sidebar.
const appVersion = computed(() => appInfo.value?.current_version ?? null)

// The instance brand, shown at the top of the desktop panel and of the mobile drawer. Served from
// the SHARED theme query, so this costs no extra request and nothing is awaited before mount — the
// brand shows the product fallback for a frame and then swaps in the configured name.
const { brandName, brandLogoUrl } = useBrand()
// A logo that fails to decode (a corrupt upload, a file removed underneath us) must degrade to the
// text brand rather than leave a broken-image glyph in the most visible spot on screen. Reset
// whenever the URL changes, so a REPLACEMENT upload gets a fresh chance to load.
const logoBroken = ref(false)
watch(brandLogoUrl, () => {
  logoBroken.value = false
})

const isMobile = ref(false)
const drawerOpen = ref(false)
let mql: MediaQueryList

const {
  width: panelWidth,
  startDrag: startPanelResize,
  onKeydown: onPanelResizeKey,
  reset: resetPanelWidth,
} = useResizablePanel()

function updateMobile(e: MediaQueryListEvent | MediaQueryList) {
  isMobile.value = e.matches
  if (!e.matches) drawerOpen.value = false
}

onMounted(() => {
  mql = window.matchMedia('(max-width: 1024px)')
  isMobile.value = mql.matches
  mql.addEventListener('change', updateMobile)
})

onUnmounted(() => {
  mql?.removeEventListener('change', updateMobile)
})

const isAdminContext = computed(() =>
  route.path.startsWith('/settings') || route.path.startsWith('/tag'),
)

const brandDestination = destination('documents')
const addDestination = destination('document-add')

// The two links pinned to the bottom of the panel and of the drawer. Tags takes its longer wording
// here, where no heading around it says what the link opens.
const footerNavItems = computed(() => {
  const tags = destination('tags')
  const settings = destination('settings-hub')
  // "page" is the screen itself, "true" the section it belongs to: on a settings page the panel above
  // already names the exact page.
  const current = (own: string, inSection: boolean) =>
    route.name === own ? 'page' : inSection ? 'true' : undefined
  return [
    {
      ...tags,
      label: t(tags.actionLabelKey ?? tags.labelKey),
      active: route.path.startsWith('/tag'),
      current: current('tags', route.name === 'tag-edit'),
    },
    {
      ...settings,
      label: t(settings.labelKey),
      active: route.path.startsWith('/settings'),
      current: current('settings-hub', String(route.name).startsWith('settings-')),
    },
  ] as const
})

// A plain `#main-content` link would be read as a route by the hash router and leave the screen, so
// the skip link moves the focus itself and the address never changes.
const mainEl = ref<HTMLElement | null>(null)
function skipToContent() {
  mainEl.value?.focus()
}

function handleDesktopTagSelect(tagId: string) {
  tf.toggleTag(tagId)
}

function handleMobileTagSelect(tagId: string) {
  tf.toggleTag(tagId)
  drawerOpen.value = false
}

</script>

<template>
  <div class="app-layout" v-if="!auth.isAnonymous">
    <a href="#main-content" class="skip-link" @click.prevent="skipToContent">{{ t('ui.skip_to_content') }}</a>
    <AppHeader @toggle-drawer="drawerOpen = !drawerOpen" :isMobile="isMobile" />

    <div class="app-body">
      <!-- Desktop left panel -->
      <aside
        v-if="!isMobile"
        class="left-panel"
        :style="{ width: panelWidth + 'px', minWidth: panelWidth + 'px' }"
      >
        <!-- Brand + add document -->
        <div class="panel-brand-row">
          <router-link :to="{ name: brandDestination.routeName }" class="panel-brand">
            <img
              v-if="brandLogoUrl && !logoBroken"
              :src="brandLogoUrl"
              class="panel-brand-logo"
              alt=""
              @error="logoBroken = true"
            />
            <span class="panel-brand-name">{{ brandName }}</span>
          </router-link>
          <Button
            :icon="addDestination.icon"
            size="small"
            rounded
            @click="router.push({ name: addDestination.routeName })"
            :aria-label="t(addDestination.labelKey)"
            v-tooltip.right="t(addDestination.labelKey)"
          />
        </div>

        <!-- Contextual middle -->
        <div class="panel-middle">
          <!-- Documents context: tag tree -->
          <template v-if="!isAdminContext">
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
              @select-tag="handleDesktopTagSelect"
            />
          </template>

          <!-- Admin context: settings/tag nav -->
          <template v-else>
            <AdminNavPanel
              :mode="route.path.startsWith('/tag') ? 'tag' : 'settings'"
              :is-admin="auth.isAdmin"
              :current-route-name="route.name"
              @back="tf.navigateToDocuments()"
            />
          </template>
        </div>

        <!-- Footer nav -->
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
            >{{ link.label }}</a>
          </div>
        </div>

        <!-- Resize handle (desktop only) -->
        <div
          class="panel-resizer"
          role="separator"
          aria-orientation="vertical"
          tabindex="0"
          :aria-label="t('ui.resize_panel')"
          :aria-valuenow="panelWidth"
          aria-valuemin="200"
          aria-valuemax="480"
          @pointerdown="startPanelResize"
          @keydown="onPanelResizeKey"
          @dblclick="resetPanelWidth"
        />
      </aside>

      <!-- Mobile drawer -->
      <Drawer
        v-if="isMobile"
        v-model:visible="drawerOpen"
        position="left"
        :showCloseIcon="true"
        class="mobile-panel-drawer"
      >
        <template #header>
          <router-link :to="{ name: brandDestination.routeName }" class="panel-brand" @click="drawerOpen = false">
            <img
              v-if="brandLogoUrl && !logoBroken"
              :src="brandLogoUrl"
              class="panel-brand-logo"
              alt=""
              @error="logoBroken = true"
            />
            <span class="panel-brand-name">{{ brandName }}</span>
          </router-link>
        </template>
        <div class="mobile-panel-body">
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
            @select-tag="handleMobileTagSelect"
          />
          <AdminNavPanel
            v-if="isAdminContext"
            :mode="route.path.startsWith('/tag') ? 'tag' : 'settings'"
            :is-admin="auth.isAdmin"
            :current-route-name="route.name"
            @back="tf.navigateToDocuments(); drawerOpen = false"
            @navigate="drawerOpen = false"
          />
          <div class="panel-footer">
            <div v-if="appVersion && isAdminContext" class="panel-footer-version">{{ `v${appVersion}` }}</div>
            <nav class="panel-footer-nav" :aria-label="t('ui.nav.primary')">
              <router-link
                v-for="item in footerNavItems"
                :key="item.key"
                :to="{ name: item.routeName }"
                class="footer-link"
                :aria-current="item.current"
                @click="drawerOpen = false"
              >
                <i :class="item.icon" /><span>{{ item.label }}</span>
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
                @click="drawerOpen = false"
              >{{ link.label }}</a>
            </div>
          </div>
        </div>
      </Drawer>

      <!-- Main content -->
      <main id="main-content" ref="mainEl" class="app-content" tabindex="-1">
        <DefaultPasswordBanner />
        <router-view />
      </main>
    </div>
  </div>

  <!-- Unauthenticated: no left panel -->
  <div v-else>
    <router-view />
  </div>
</template>

<style scoped>
.app-layout {
  display: flex;
  flex-direction: column;
  /* #277: on a phone, 100vh is the LARGE viewport (browser chrome retracted) — with the
     URL bar visible the shell overhangs the visible viewport by the chrome height, so the
     PAGE itself scrolls and drags the "pinned" header/toolbar chrome along before any
     inner container moves. 100dvh tracks the dynamic viewport, so the shell always fits
     exactly and the only vertical scrolling is the intended inner containers'. The vh
     line stays as the fallback for engines without dvh (identical there to today's
     behaviour); on desktop dvh === vh, so nothing changes. */
  height: 100vh;
  height: 100dvh;
}

/* Out of the layout until it has the focus, so the shell looks the same to everyone who never tabs
   to it. The colours are the plain text pair, not the brand: an operator may pick any brand colour,
   and this has to stay readable on all of them. */
.skip-link {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 10;
  padding: var(--teedy-space-sm) var(--teedy-space-md);
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--teedy-radius-sm);
  font-size: var(--teedy-font-size-md);
  color: var(--p-text-color);
  background: var(--p-content-background);
}
.skip-link:not(:focus) {
  width: 1px;
  height: 1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.app-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

/* --- Left panel --- */

.left-panel {
  position: relative;
  width: 250px;
  min-width: 250px;
  flex-shrink: 0;
  border-right: 1px solid var(--p-content-border-color);
  display: flex;
  flex-direction: column;
  background: var(--p-content-background);
}

/* --- Resize handle --- */

.panel-resizer {
  position: absolute;
  top: 0;
  right: -3px;
  width: 6px;
  height: 100%;
  cursor: col-resize;
  z-index: 5;
  background: transparent;
  transition: background 0.12s;
  touch-action: none;
}
.panel-resizer::after {
  content: '';
  position: absolute;
  top: 0;
  left: 2px;
  width: 2px;
  height: 100%;
  background: transparent;
  transition: background 0.12s;
}
.panel-resizer:hover::after,
.panel-resizer:focus-visible::after {
  background: var(--p-primary-color);
}
.panel-resizer:focus-visible {
  outline: none;
}

.panel-brand-row {
  padding: 0.75rem 1rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  flex-shrink: 0;
}
/* The add-document button keeps its size; the brand is what yields when the name is long. */
.panel-brand-row > :not(.panel-brand) {
  flex-shrink: 0;
}

.panel-brand {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  /* min-width:0 is what lets the name ellipsize instead of forcing the row wider: a flex item's
     default min-width:auto refuses to shrink below its content. The name field allows 30
     characters, well past what the panel is wide enough to show. */
  min-width: 0;
  font-size: 1.25rem;
  font-weight: 700;
  color: var(--p-primary-color);
  letter-spacing: -0.02em;
  text-decoration: none;
}
.panel-brand:hover {
  text-decoration: none;
  opacity: 0.85;
}
/* The uploaded logo is arbitrary operator content of unknown aspect ratio, so it is bounded on
   BOTH axes and never dictates the row's height. */
.panel-brand-logo {
  flex: 0 0 auto;
  height: 1.5rem;
  max-width: 2.5rem;
  width: auto;
  object-fit: contain;
}
.panel-brand-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.panel-middle {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  /* #299: the pane's contextual middle scrolls ITSELF when its content does not fit. It used
     to be `overflow: hidden`, which still clipped the surplus but refused the wheel/trackpad
     input that would reach it — so in a short window (a laptop with browser chrome, a tiled
     window) the settings nav's last entry was sliced by the pinned footer with no way to get
     at it but browser zoom. The tag tree is unaffected: `.panel-tree` is `flex: 1` with its
     own `overflow-y: auto`, so it absorbs the surplus itself and this container has nothing
     left to scroll — one scrollbar in the column, never two. The admin nav (AdminNavPanel)
     has no such inner scroller and is what overflows here.
     overflow-x stays HIDDEN: nothing in this column may scroll sideways. */
  overflow-x: hidden;
  overflow-y: auto;
}

/* --- Footer nav --- */

.panel-footer {
  border-top: 1px solid var(--p-content-border-color);
  padding: 0.5rem 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  flex-shrink: 0;
}

/* Repeats the footer's own column and gap: the links sit exactly where they did as its children. */
.panel-footer-nav {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.panel-footer-version {
  padding: 0.125rem 0.5rem 0.375rem;
  font-size: 0.6875rem;
  color: var(--p-text-muted-color);
  font-variant-numeric: tabular-nums;
}

.footer-link {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem;
  border-radius: 4px;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
  text-decoration: none;
  transition: background 0.12s, color 0.12s;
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
  font-size: 0.875rem;
  width: 1.125rem;
  text-align: center;
}

.footer-external-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 0.75rem;
  padding: 0.375rem 0.5rem 0.125rem;
  margin-top: 0.125rem;
  border-top: 1px solid var(--p-content-border-color);
}
.footer-external-link {
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
  text-decoration: none;
}
.footer-external-link:hover {
  color: var(--p-text-color);
  text-decoration: underline;
}

/* --- Main content --- */

.app-content {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}
/* It takes the focus from the skip link, and from any click on its empty space; neither is a control
   being selected, so there is nothing to ring. */
.app-content:focus {
  outline: none;
}

/* --- Mobile --- */

.mobile-panel-drawer :deep(.p-drawer) {
  width: 280px;
}

.mobile-panel-body {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.mobile-panel-body .panel-footer {
  margin-top: auto;
}
</style>
