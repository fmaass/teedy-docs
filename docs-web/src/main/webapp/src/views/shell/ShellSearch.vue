<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import IconField from 'primevue/iconfield'
import InputIcon from 'primevue/inputicon'
import InputText from 'primevue/inputtext'
import { useTagFilterStore } from '../../stores/tagFilter'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const tf = useTagFilterStore()

// The list has a search field of its own, and both show one text. Anywhere else the text is only a
// draft until Enter, because the filter of the list must not change behind the user's back.
const onList = computed(() => route.name === 'documents')
const draft = ref('')
const text = computed({
  get: () => (onList.value ? tf.searchText : draft.value),
  set: (value: string | undefined) => {
    if (onList.value) tf.searchText = value ?? ''
    else draft.value = value ?? ''
  },
})
watch(() => route.name, (_name, left) => {
  draft.value = ''
  // Typed while the next screen was loading.
  if (left === 'documents') tf.dropPendingSearch()
})
onUnmounted(
  router.beforeEach((to, from) => {
    if (from.name === 'documents' && to.name !== 'documents') tf.dropPendingSearch()
  }),
)

function search() {
  if (onList.value) tf.commitSearch()
  // A search from another screen is a new one, without the filter left over from the list: the list takes
  // its filter from the address it is entered with.
  else if (draft.value.trim()) void router.push({ name: 'documents', query: { search: draft.value.trim() } })
}

// Some browsers draw a cross that empties the field, and report its use with this event. They send it
// for Enter as well, which the form already handles on the other screens.
function onNativeSearch() {
  if (onList.value) tf.commitSearch()
}

const form = useTemplateRef('form')

// Everything that takes the character itself, or picks an entry by the letters typed.
const TAKES_TEXT = [
  'input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"], [type="file"], [type="color"])',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="menu"]',
].join(', ')

/** False while there is no field to go to. */
function focus(): boolean {
  const input = form.value?.querySelector('input')
  if (!input) return false
  input.focus()
  input.select()
  return true
}
defineExpose({ focus })

function onKeydown(event: KeyboardEvent) {
  if (event.key !== '/' || event.defaultPrevented || event.isComposing) return
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.target instanceof Element && event.target.closest(TAKES_TEXT)) return
  // A dialog keeps the focus until it is closed.
  if (document.querySelector('[aria-modal="true"]')) return
  if (focus()) event.preventDefault()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <form ref="form" role="search" class="shell-search" @submit.prevent="search">
    <IconField>
      <InputIcon class="pi pi-search" aria-hidden="true" />
      <InputText
        v-model="text"
        type="search"
        size="small"
        fluid
        autocomplete="off"
        enterkeyhint="search"
        aria-keyshortcuts="/"
        data-control="search"
        :aria-label="t('ui.top_bar.search')"
        :placeholder="t('ui.top_bar.search')"
        @search="onNativeSearch"
      />
    </IconField>
  </form>
</template>

<style scoped>
/* The only part of the bar that gives way when the window gets narrow. */
.shell-search {
  flex: 1;
  min-width: 0;
  max-width: 32rem;
}
</style>
