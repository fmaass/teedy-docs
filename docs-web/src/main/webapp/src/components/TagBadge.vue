<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useReadableTagText } from '../composables/useReadableTagText'
import TagIconMark from './TagIconMark.vue'

const { t } = useI18n()

const props = defineProps<{
  name: string
  color: string
  removable?: boolean
  /**
   * Opt-in: render the chip as an interactive button that filters by this tag.
   * Default (false) keeps the chip an inert, non-interactive span so the existing
   * render sites are untouched. Mutually additive with `removable` is not intended
   * — a chip is either a clickable filter action or a removable label.
   */
  clickable?: boolean
  /**
   * The tag's stored icon (#287): `emoji:<grapheme>`, `set:<iconId>`, or nothing.
   *
   * Optional at every one of the eight call sites, and a tag WITHOUT one must render exactly
   * as it did before icons existed — see the render note below.
   */
  icon?: string | null
}>()

const emit = defineEmits<{
  remove: []
  select: []
}>()

const readableText = useReadableTagText()
const textColor = computed(() => {
  const readable = readableText(props.color)
  if (readable) return readable
  const hex = props.color.replace('#', '')
  if (hex.length < 6) return '#ffffff'
  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luminance > 0.6 ? '#1e1e1e' : '#ffffff'
})

// --- The tag icon (#287) ---
//
// Drawn by TagIconMark, which is written so that a tag WITHOUT an icon contributes nothing at all
// to the chip's DOM — see the note in that component, and TagBadge.icon.spec.ts, which freezes
// the no-icon chip's HTML as a literal captured from this component before icons existed. Three
// of the eight surfaces this chip renders on are screenshotted by the standing visual gate.
</script>

<template>
  <button
    v-if="clickable"
    type="button"
    class="teedy-tag tag-clickable"
    :style="{ backgroundColor: color, color: textColor }"
    :aria-label="t('tag.filter_by_tag', { name })"
    @click="emit('select')"
  ><TagIconMark :icon="icon" />{{ name }}</button>
  <span v-else class="teedy-tag" :style="{ backgroundColor: color, color: textColor }"><TagIconMark :icon="icon" />{{ name }}<button v-if="removable" type="button" class="tag-remove-btn" :aria-label="t('tag.remove_tag', { name })" @click.stop="emit('remove')"><i class="pi pi-times" /></button></span>
</template>

<style scoped>
/* Clickable chip: strip the native button chrome so it keeps the .teedy-tag
   pill look, then add the interactive affordances (pointer cursor + a subtle
   hover/focus lift). The color/contrast is inherited from .teedy-tag + the
   inline background — this rule must not touch it. */
.tag-clickable {
  border: none;
  font-family: inherit;
  cursor: pointer;
  transition: filter 0.12s, box-shadow 0.12s;
}
.tag-clickable:hover {
  filter: brightness(1.08);
}
/* There the text is chosen for exactly this background, which must not change under it. */
:global(.new-shell .tag-clickable:hover) {
  filter: none;
  text-decoration: underline;
}
.tag-clickable:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--p-primary-color);
}

.tag-remove-btn {
  all: unset;
  font-size: 0.625rem;
  margin-left: 0.25rem;
  opacity: 0.7;
  cursor: pointer;
  border-radius: 50%;
  transition: opacity 0.15s;
  color: inherit;
  display: inline-flex;
  align-items: center;
}
.tag-remove-btn:hover,
.tag-remove-btn:focus-visible {
  opacity: 1;
}
</style>
