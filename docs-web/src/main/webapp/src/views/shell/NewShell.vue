<script setup lang="ts">
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth'
import { useNewShellMark, useSkipLink } from '../../composables/useShell'
import { focusMenuControl, useFocusAcrossModes, useNewShellViewport } from '../../composables/useNewShell'
import { useAnchoredOverlays } from '../../composables/useAnchoredOverlays'
import DefaultPasswordBanner from '../../components/DefaultPasswordBanner.vue'
import ShellBottomBar from './ShellBottomBar.vue'
import ShellDrawer from './ShellDrawer.vue'
import ShellNavigation from './ShellNavigation.vue'
import ShellRail from './ShellRail.vue'
import ShellSidePanel from './ShellSidePanel.vue'
import ShellTopBar from './ShellTopBar.vue'
import { provideReadableTagText } from '../../composables/useReadableTagText'
import { provideSurroundingShell } from '../../composables/useSurroundingShell'
import { useHouseTheme } from '../../theme/houseTheme'

// The frame only: what goes into the top bar, the side panel and the drawer is theirs, so each can be
// replaced on its own.
const { t } = useI18n()
const auth = useAuthStore()
const { mode, drawerOpen } = useNewShellViewport()
const { mainEl, skipToContent } = useSkipLink()
useNewShellMark()
useHouseTheme()
provideReadableTagText()

const shellEl = useTemplateRef('shell')
const topBar = useTemplateRef('topBar')
const sidePanel = useTemplateRef('sidePanel')
const drawer = useTemplateRef('drawer')

function openAbout() {
  // When it closes, the dialog gives the focus back to what had it, and an entry of the drawer is gone by then.
  if (drawerOpen.value) focusMenuControl()
  drawerOpen.value = false
  topBar.value?.openAbout()
}
provideSurroundingShell({ openAbout })

useFocusAcrossModes(mode, shellEl, mainEl)
// Both, because the navigation can take room from the screen without a change of the window.
useAnchoredOverlays(shellEl, mainEl)

// There is one navigation for the panel and the drawer, and it moves between them. A second one would come
// up without what has been typed into the search of the tags and without the tags that were opened. With
// neither of them on screen it waits outside of the page, and before its first use there is none.
const waiting = document.createElement('div')
const navigationHost = computed(() => sidePanel.value?.navigation ?? drawer.value?.navigation ?? null)
const navigationAt = shallowRef<HTMLElement | null>(null)
watch(navigationHost, (host) => {
  if (host || navigationAt.value) navigationAt.value = host ?? waiting
})
</script>

<template>
  <div v-if="!auth.isAnonymous" ref="shell" class="app-shell" data-shell="new">
    <a href="#main-content" class="skip-link" @click.prevent="skipToContent">{{ t('ui.skip_to_content') }}</a>
    <ShellTopBar ref="topBar" :mode="mode" />

    <div class="app-body">
      <ShellSidePanel v-if="mode === 'panel'" ref="sidePanel" />
      <ShellRail v-if="mode === 'rail'" :drawerOpen="drawerOpen" @open-drawer="drawerOpen = true" />
      <ShellDrawer v-if="mode !== 'panel'" ref="drawer" v-model:visible="drawerOpen" />
      <Teleport v-if="navigationAt" :to="navigationAt">
        <ShellNavigation @navigate="drawerOpen = false" @about="openAbout" />
      </Teleport>

      <main id="main-content" ref="mainEl" class="app-content" tabindex="-1">
        <DefaultPasswordBanner />
        <router-view />
      </main>
    </div>

    <ShellBottomBar
      v-if="mode === 'bar'"
      :drawerOpen="drawerOpen"
      @search="topBar?.focusSearch()"
      @open-drawer="drawerOpen = true"
    />
  </div>

  <!-- The session ended and its document is about to be replaced: no chrome, only the screen. -->
  <div v-else>
    <router-view />
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  /* On a phone 100vh is the viewport without the browser's own bars, so with them visible the whole
     page would scroll. 100dvh follows them; the first line is for engines that do not know it. */
  height: 100vh;
  height: 100dvh;
}

/* Out of the layout until it has the focus. The colours are the plain text pair and not the brand,
   which an operator may set to anything. */
.skip-link {
  position: absolute;
  top: var(--teedy-space-sm);
  left: var(--teedy-space-sm);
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

.app-content {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}
/* It takes the focus from the skip link and from any click on its empty space; neither is a control
   being selected, so there is nothing to ring. */
.app-content:focus {
  outline: none;
}
</style>
