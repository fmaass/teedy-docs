<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '../../stores/auth'
import { useAppInfo } from '../../composables/useAppInfo'
import { useBrand } from '../../composables/useThemeBranding'
import { useSurroundingShell } from '../../composables/useSurroundingShell'
import { newShellSettingsSections, settingsSections } from '../../constants/navigation'

// #64: the /settings landing hub — a GROUPED, ANNOTATED list (NOT a card grid, no
// search, no widgets, no recents). The Personal section is always shown; the
// admin groups render only for an admin. Each entry carries its nav icon, its title and
// a one-line description — the description is what makes the hub worth more than the
// left nav, which renders the same registry sections without it.

const { t } = useI18n()
const auth = useAuthStore()

const shell = useSurroundingShell()

const sections = computed(() => (shell ? newShellSettingsSections : settingsSections)(auth.isAdmin))

// #64 nice-to-have: a subtle version line at the top, from the SHARED app-info query
// (same cached key AdminNavPanel/AboutDialog use — no new fetch).
const { data: appInfo } = useAppInfo()
const version = computed(() => appInfo.value?.current_version ?? null)

// #254: the intro sentence used to hardcode the product name, so a renamed instance still read
// as stock Teedy on the very screen its admin renames it from. Same SHARED theme query the
// sidebar/drawer/About dialog brand already reads — no extra request, and nothing awaited before
// mount: until the payload lands brandName is the product fallback and then swaps in.
const { brandName } = useBrand()
</script>

<template>
  <div class="settings-hub">
    <header class="hub-head">
      <h1>{{ t('ui.settings.hub.heading') }}</h1>
      <p class="hub-intro">{{ t('ui.settings.hub.intro', { brand: brandName }) }}</p>
      <p v-if="version" class="hub-version">{{ `v${version}` }}</p>
    </header>

    <section v-for="section in sections" :key="section.key" class="hub-section">
      <h2>{{ t(section.labelKey) }}</h2>
      <nav :aria-label="t(section.labelKey)">
        <ul class="hub-list">
          <li v-for="entry in section.destinations" :key="entry.key">
            <component
              :is="entry.routeName ? 'router-link' : 'button'"
              v-bind="
                entry.routeName
                  ? { to: { name: entry.routeName } }
                  : { type: 'button', 'aria-haspopup': 'dialog', onClick: shell?.openAbout }
              "
              class="hub-entry"
            >
              <i :class="entry.icon" class="hub-entry-icon" aria-hidden="true" />
              <span class="hub-entry-text">
                <span class="hub-entry-title">{{ t(entry.labelKey) }}</span>
                <span class="hub-entry-desc">{{ t(entry.descKey) }}</span>
              </span>
            </component>
          </li>
        </ul>
      </nav>
    </section>
  </div>
</template>

<style scoped>
.settings-hub {
  display: flex;
  flex-direction: column;
  gap: 1.75rem;
}

.hub-head h1 {
  font-size: 1.5rem;
  font-weight: 700;
  color: var(--p-text-color);
  margin: 0;
}

.hub-intro {
  margin: 0.375rem 0 0;
  color: var(--p-text-muted-color);
  font-size: 0.875rem;
}

.hub-version {
  margin: 0.25rem 0 0;
  color: var(--p-text-muted-color);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}

.hub-section h2 {
  font-size: 0.6875rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--p-text-muted-color);
  margin: 0 0 0.5rem;
}

.hub-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.hub-entry {
  display: flex;
  align-items: flex-start;
  gap: 0.75rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--p-content-border-color);
  border-radius: 6px;
  text-decoration: none;
  color: var(--p-text-color);
  background: var(--p-content-background);
  transition: background 0.12s, border-color 0.12s;
}

button.hub-entry {
  width: 100%;
  font: inherit;
  text-align: start;
  cursor: pointer;
}

.hub-entry:hover {
  background: var(--p-content-hover-background);
  border-color: var(--p-primary-color);
  text-decoration: none;
}

.hub-entry-icon {
  font-size: 1rem;
  width: 1.25rem;
  text-align: center;
  color: var(--p-primary-color);
  margin-top: 0.125rem;
}

.hub-entry-text {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  min-width: 0;
}

.hub-entry-title {
  font-size: 0.9375rem;
  font-weight: 600;
  color: var(--p-text-color);
}

.hub-entry-desc {
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}
</style>
