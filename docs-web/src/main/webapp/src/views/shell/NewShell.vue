<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth'
import { useNewShellMark, useShellViewport, useSkipLink } from '../../composables/useShell'
import DefaultPasswordBanner from '../../components/DefaultPasswordBanner.vue'
import ShellDrawer from './ShellDrawer.vue'
import ShellSidePanel from './ShellSidePanel.vue'
import ShellTopBar from './ShellTopBar.vue'
import { provideReadableTagText } from '../../composables/useReadableTagText'
import { useHouseTheme } from '../../theme/houseTheme'

// The frame only: what goes into the top bar, the side panel and the drawer is theirs, so each can be
// replaced on its own.
const { t } = useI18n()
const auth = useAuthStore()
const { isMobile, drawerOpen } = useShellViewport()
const { mainEl, skipToContent } = useSkipLink()
useNewShellMark()
useHouseTheme()
provideReadableTagText()
</script>

<template>
  <div v-if="!auth.isAnonymous" class="app-shell" data-shell="new">
    <a href="#main-content" class="skip-link" @click.prevent="skipToContent">{{ t('ui.skip_to_content') }}</a>
    <ShellTopBar :isMobile="isMobile" @toggle-drawer="drawerOpen = !drawerOpen" />

    <div class="app-body">
      <ShellSidePanel v-if="!isMobile" />
      <ShellDrawer v-else v-model:visible="drawerOpen" />

      <main id="main-content" ref="mainEl" class="app-content" tabindex="-1">
        <DefaultPasswordBanner />
        <router-view />
      </main>
    </div>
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
