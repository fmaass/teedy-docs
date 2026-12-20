<script setup lang="ts">
import { computed, ref, useId, useTemplateRef, type ComponentPublicInstance } from 'vue'
import { useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import Button from 'primevue/button'
import Menu from 'primevue/menu'
import type { MenuItem } from 'primevue/menuitem'
import { useToast } from 'primevue/usetoast'
import { destination } from '../../constants/navigation'
import { useAppearance, type Appearance } from '../../composables/useAppearance'
import { useSignOut } from '../../composables/useSignOut'
import { useAuthStore } from '../../stores/auth'

const emit = defineEmits<{ about: [] }>()

const router = useRouter()
const { t } = useI18n()
const toast = useToast()
const auth = useAuthStore()
const signOut = useSignOut()
const { appearance, choose } = useAppearance()

const menu = useTemplateRef('menu')
const button = useTemplateRef<ComponentPublicInstance>('button')
const menuId = useId()
const isOpen = ref(false)

// The menu gives the focus back itself after a key, but not when a change of the window closes it. What has
// taken the focus out of the menu in the meantime, such as a dialog or another control, keeps it.
function onHide() {
  isOpen.value = false
  if (document.getElementById(menuId)?.contains(document.activeElement)) button.value?.$el.focus()
}

const link = (key: 'account' | 'api-keys'): MenuItem => {
  const { icon, labelKey, routeName } = destination(key)
  return { icon, label: t(labelKey), command: () => router.push({ name: routeName }) }
}

async function change(next: Appearance) {
  if (await choose(next)) return
  toast.add({ severity: 'warn', summary: t('ui.top_bar.not_stored'), life: 6000 })
}

const choice = (value: Appearance, label: string): MenuItem => {
  const checked = appearance.value === value
  return { icon: checked ? 'pi pi-circle-fill' : 'pi pi-circle', label, checked, command: () => change(value) }
}

const entries = computed<MenuItem[]>(() => [
  link('account'),
  link('api-keys'),
  { separator: true },
  {
    label: t('ui.account.appearance'),
    items: [
      choice('light', t('ui.top_bar.light')),
      choice('dark', t('ui.top_bar.dark')),
      choice('system', t('ui.top_bar.system')),
    ],
  },
  { separator: true },
  { icon: 'pi pi-info-circle', label: t('ui.about.title'), command: () => emit('about') },
  { icon: 'pi pi-sign-out', label: t('index.logout'), command: () => void signOut() },
])

const menuParts = {
  // PrimeVue's menu knows no choices, so the three of the appearance are given their role here. The
  // heading above them is outside of what a screen reader announces for an entry.
  item: ({ context }: { context: { item: MenuItem } }) =>
    context.item.checked === undefined
      ? {}
      : {
          role: 'menuitemradio',
          'aria-checked': context.item.checked,
          'aria-label': `${t('ui.account.appearance')}: ${context.item.label}`,
        },
  // Its entries are links without an address, which the colour of plain links would paint.
  itemLink: { class: 'account-menu-link' },
}
</script>

<template>
  <Button
    ref="button"
    text
    size="small"
    severity="secondary"
    class="account-button"
    aria-haspopup="menu"
    :aria-expanded="isOpen"
    :aria-controls="isOpen ? menuId : undefined"
    :aria-label="t('ui.top_bar.account_menu', { name: auth.username })"
    @click="menu?.toggle($event)"
  >
    <i class="pi pi-user" aria-hidden="true" />
    <span class="account-name">{{ auth.username }}</span>
    <i class="pi pi-chevron-down account-chevron" aria-hidden="true" />
  </Button>
  <Menu :id="menuId" ref="menu" :model="entries" :pt="menuParts" popup @show="isOpen = true" @hide="onHide">
    <template #start>
      <div class="account-menu-name">{{ auth.username }}</div>
    </template>
  </Menu>
</template>

<style scoped>
/* The grey of secondary buttons is too light on the background the button has while pressed. */
.account-button {
  flex-shrink: 0;
  color: var(--p-text-color);
}
/* A name can be any length, and the button must not push the others out of the bar. */
.account-name {
  max-width: 12rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.account-chevron {
  font-size: var(--teedy-font-size-xs);
}
/* Where the bar has no room for the name, the menu is the place to read it. */
.account-menu-name {
  display: none;
  max-width: 16rem;
  padding: var(--teedy-space-sm) var(--teedy-space-md);
  border-bottom: 1px solid var(--p-content-border-color);
  font-weight: 600;
  overflow-wrap: anywhere;
}
:global(a.account-menu-link),
:global(a.account-menu-link:hover) {
  color: inherit;
  text-decoration: none;
}
@media (max-width: 639px) {
  .account-name,
  .account-chevron {
    display: none;
  }
  .account-menu-name {
    display: block;
  }
}
</style>
