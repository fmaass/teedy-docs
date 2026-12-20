<script setup lang="ts">
import { ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import Button from 'primevue/button'
import DesignTokens from './DesignTokens.vue'
import GalleryExample from './GalleryExample.vue'
import { GALLERY_MARKER } from './fixtures'
import { registry } from './registry'
import { useNewShellMark } from '../../composables/useShell'
import { provideReadableTagText } from '../../composables/useReadableTagText'
import { readShell, storeShell } from '../../shellPreference'
import { useHouseTheme } from '../../theme/houseTheme'
import { writeDeviceSetting } from '../../utils/deviceStorage'
import ShellNavLink from '../../views/shell/ShellNavLink.vue'
import type { GalleryState, LeftOutComponent, ShownComponent } from './types'

// Developer text, so it stays out of the locale files.
const TEXT = {
  title: 'Component gallery',
  theme: 'Light / dark',
  shell: 'Old / new shell',
  tokens: 'Design tokens',
  leftOut: 'Left out',
  navLink: 'ShellNavLink',
  noFixtures:
    'The gallery runs on its own data. Start it with "npm run gallery"; this server passes API calls on to a real backend, which the examples would change.',
}

// Only that mode answers the API calls from fixtures.
const hasFixtures = import.meta.env.MODE === 'gallery'

const shown = registry.filter((entry): entry is ShownComponent => 'states' in entry)
const leftOut = registry.filter((entry): entry is LeftOutComponent => 'leftOut' in entry)

// The page has no shell, so it puts on what the new one gives to everything inside it.
const inNewShell = readShell() === 'new'
if (inNewShell) {
  useNewShellMark()
  useHouseTheme()
  provideReadableTagText()
}
// Not one of the shared components, but the only text the new shell itself draws on a tint.
const currentPage: GalleryState = {
  name: 'current page',
  component: ShellNavLink,
  props: { to: '/__component-gallery', label: 'Documents', icon: 'pi pi-file', current: 'page' },
}

const blockedLink = ref('')
// The pages behind the examples' links need a backend.
onBeforeRouteLeave((to) => {
  blockedLink.value = to.fullPath
  return false
})

function toggleTheme() {
  const dark = document.documentElement.classList.toggle('dark-mode')
  writeDeviceSetting('teedy-dark-mode', String(dark))
}

// The theme family of the new shell is loaded while the app starts.
function toggleShell() {
  if (storeShell(inNewShell ? 'old' : 'new')) window.location.reload()
}

function jumpTo(name: string) {
  document.getElementById(`gallery-${name}`)?.scrollIntoView()
}
</script>

<template>
  <main class="component-gallery" :data-marker="GALLERY_MARKER">
    <header class="gallery-head">
      <h1>{{ TEXT.title }}</h1>
      <Button class="gallery-theme" size="small" severity="secondary" :label="TEXT.theme" @click="toggleTheme" />
      <Button size="small" severity="secondary" :label="TEXT.shell" @click="toggleShell" />
      <output v-if="blockedLink" class="gallery-blocked-link">{{ `Link not followed: ${blockedLink}` }}</output>
    </header>

    <p v-if="!hasFixtures">{{ TEXT.noFixtures }}</p>
    <template v-else>
      <nav class="gallery-nav">
        <button v-for="entry in shown" :key="entry.name" type="button" @click="jumpTo(entry.name)">
          {{ entry.name }}
        </button>
      </nav>

      <section class="gallery-tokens">
        <h2>{{ TEXT.tokens }}</h2>
        <DesignTokens />
      </section>

      <section v-for="entry in shown" :id="`gallery-${entry.name}`" :key="entry.name" class="gallery-entry">
        <h2>{{ entry.name }}</h2>
        <GalleryExample v-for="state in entry.states" :key="state.name" :component="entry.name" :state="state" />
      </section>

      <section v-if="inNewShell" class="gallery-entry">
        <h2>{{ TEXT.navLink }}</h2>
        <GalleryExample component="ShellNavLink" :state="currentPage" />
      </section>

      <section class="gallery-left-out">
        <h2>{{ TEXT.leftOut }}</h2>
        <dl>
          <template v-for="entry in leftOut" :key="entry.name">
            <dt>{{ entry.name }}</dt>
            <dd>{{ entry.leftOut }}</dd>
          </template>
        </dl>
      </section>
    </template>
  </main>
</template>

<style scoped>
.component-gallery {
  max-width: 80rem;
  margin: 0 auto;
  padding: var(--teedy-space-xl);
}

.gallery-head {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-lg);
}

.gallery-nav {
  display: flex;
  flex-wrap: wrap;
  gap: var(--teedy-space-xs) var(--teedy-space-md);
}

.gallery-nav button {
  border: 0;
  padding: 0;
  background: none;
  color: var(--teedy-brand);
  cursor: pointer;
}

.gallery-entry {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--teedy-space-lg);
  margin-top: var(--teedy-space-2xl);
}

.gallery-entry h2 {
  margin: 0;
}

.gallery-left-out dt {
  font-weight: 600;
}
</style>
