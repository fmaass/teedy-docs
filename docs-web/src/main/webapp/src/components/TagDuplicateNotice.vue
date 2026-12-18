<script setup lang="ts">
/**
 * "A tag of this name is already among the tags you can see" — shown under the name field of the
 * three places a tag is created (#315): the tag management page's compact row and full form, and
 * the document editor's create panel.
 *
 * A warning and nothing more. The create stays enabled: same-named tags under different parents
 * can be intended, and the reporter's problem was not being TOLD, not being allowed.
 *
 * The region is rendered even while it is empty, so the name field's `aria-describedby` always
 * points at something and a screen reader hears the warning as it appears (a live region that
 * is inserted together with its text is often not announced). An empty region adds no layout:
 * the spacing belongs to the message inside it.
 */
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import Message from 'primevue/message'
import { type Tag } from '../api/tag'
import { findVisibleNameDuplicates } from '../utils/tagNameDuplicates'

const props = defineProps<{
  /** Id of the region, for the name field's `aria-describedby`. */
  id: string
  /** The tags the user can see — the host's GET /tag/list result, never anything wider. */
  tags: Tag[]
  /** The name as currently typed. */
  name: string
}>()

const { t } = useI18n()

/** How many paths are spelled out before the rest is summarised as a count. */
const MAX_PATHS = 3

const matches = computed(() => findVisibleNameDuplicates(props.tags, props.name))

const text = computed(() => {
  const found = matches.value
  if (found.length === 0) return ''
  // The name as it would be stored, so a stray zero-width character is not echoed back.
  const name = props.name.replace(/\p{Cf}/gu, '').trim()
  const paths = found.map((match) => match.path.join(' › '))
  if (paths.length === 1) {
    return t('ui.tag_duplicate.notice', { name, path: paths[0] })
  }
  const shown = paths.slice(0, MAX_PATHS)
  const rest = paths.length - shown.length
  if (rest > 0) shown.push(t('ui.tag_duplicate.more', { count: rest }, rest))
  return t('ui.tag_duplicate.notice_several', { name, paths: shown.join(', ') })
})

// PrimeVue's Message is an assertive alert. Under a field that changes on every keystroke an
// alert would interrupt the typing it describes, so the live behaviour is the surrounding
// region's (polite status) and the message itself carries none.
const MESSAGE_PT = { root: { role: null, 'aria-live': null, 'aria-atomic': null } }
</script>

<template>
  <div :id="id" class="tag-duplicate-region" role="status" aria-live="polite">
    <Message
      v-if="matches.length"
      severity="warn"
      size="small"
      :closable="false"
      class="tag-duplicate-notice"
      :pt="MESSAGE_PT"
    >
      {{ text }}
    </Message>
  </div>
</template>

<style scoped>
.tag-duplicate-notice {
  margin-top: 0.5rem;
}
</style>
