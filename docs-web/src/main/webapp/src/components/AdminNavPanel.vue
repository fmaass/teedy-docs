<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { destination, settingsSections } from '../constants/navigation'

const { t } = useI18n()

const props = defineProps<{
  mode: 'settings' | 'tag'
  isAdmin: boolean
  currentRouteName?: string | symbol | null
}>()

const emit = defineEmits<{
  back: []
  navigate: []
}>()

// One shape for both modes: a heading and its links. The tag screens have a single section.
const sections = computed(() => {
  if (props.mode === 'settings') return settingsSections(props.isAdmin)
  const tags = destination('tags')
  return [{ key: tags.key, labelKey: tags.labelKey, destinations: [tags] }]
})

function isNavActive(name: string) {
  return props.currentRouteName === name
}
</script>

<template>
  <nav class="admin-nav" :aria-label="mode === 'tag' ? t('ui.tags_page.title') : t('ui.nav.settings')">
    <button class="back-to-docs" @click="emit('back')">
      <i class="pi pi-arrow-left" />
      <span>{{ t('ui.back_to_documents') }}</span>
    </button>

    <template v-for="section in sections" :key="section.key">
      <div class="admin-nav-section">{{ t(section.labelKey) }}</div>
      <router-link
        v-for="item in section.destinations"
        :key="item.key"
        :to="{ name: item.routeName }"
        class="admin-nav-link"
        :class="{ active: isNavActive(item.routeName) }"
        @click="emit('navigate')"
      >
        <i :class="item.icon" />
        <span>{{ t(item.labelKey) }}</span>
      </router-link>
    </template>
  </nav>
</template>

<style scoped>
.admin-nav {
  padding: 0 0.75rem;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.back-to-docs {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.5rem 0.5rem;
  background: none;
  border: none;
  font-size: 0.8125rem;
  font-family: inherit;
  font-weight: 500;
  color: var(--p-primary-color);
  cursor: pointer;
  border-radius: 4px;
  transition: background 0.12s;
  margin-bottom: 0.5rem;
}

.back-to-docs:hover {
  background: var(--p-content-hover-background);
}

.back-to-docs i {
  font-size: 0.75rem;
}

.admin-nav-section {
  font-size: 0.6875rem;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--p-text-muted-color);
  padding: 0.5rem 0.5rem 0.25rem;
}

.admin-nav-link {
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

.admin-nav-link:hover {
  background: var(--p-content-hover-background);
  color: var(--p-text-color);
  text-decoration: none;
}

.admin-nav-link.active {
  background: color-mix(in srgb, var(--p-primary-color) 15%, transparent);
  color: var(--p-primary-color);
  font-weight: 600;
}
/* Not the brand colour, which is too close to a tint of itself. The icon keeps it. */
:global(.new-shell .admin-nav-link.active) {
  color: var(--p-text-color);
}
:global(.new-shell .admin-nav-link.active i) {
  color: var(--teedy-brand);
}

.admin-nav-link i {
  font-size: 0.875rem;
  width: 1.125rem;
  text-align: center;
}
</style>
