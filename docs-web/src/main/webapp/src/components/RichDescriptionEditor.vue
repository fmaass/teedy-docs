<script setup lang="ts">
import { computed } from 'vue'
import type Quill from 'quill'
import Editor, { type EditorLoadEvent } from 'primevue/editor'
import 'quill/dist/quill.snow.css'

// The rich description editor: a PrimeVue Editor (Quill 2) restricted to the exact format
// set the server-side DescriptionSanitizer allows. The restriction is enforced on THREE
// axes, because a toolbar restriction alone does not stop pasted markup:
//   1. a custom toolbar (the #toolbar slot below) exposes only the allowed controls;
//   2. the `formats` prop constrains Quill's content model, so any format outside the
//      list — including one arrived-at via paste — is dropped from the document;
//   3. the server sanitizer is the authoritative backstop (defense in depth).
// Keep ALLOWED_FORMATS in lockstep with DescriptionSanitizer's allowlist and the
// checked-in Quill fixtures (docs-core/src/test/resources/description-fixtures).
const ALLOWED_FORMATS = [
  'header',
  'bold',
  'italic',
  'underline',
  'strike',
  'list',
  'link',
  'blockquote',
  'code-block',
]

const props = defineProps<{
  modelValue: string
  id?: string
  ariaLabel?: string
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
}>()

const value = computed({
  get: () => props.modelValue,
  set: (v: string) => emit('update:modelValue', v ?? ''),
})

let quill: Quill | null = null
function onLoad(event: EditorLoadEvent) {
  quill = event.instance as Quill
}

let lastRewrite = { html: '', rewritten: '' }

/**
 * The text as this editor hands it back once the user has typed in it. Quill writes its own HTML
 * (hard spaces, link attributes, a paragraph for nothing at all), so an edit that was undone still
 * differs from the stored text, and only Quill itself can tell that it says the same.
 */
function asRewritten(html: string): string {
  if (!quill) return html
  if (lastRewrite.html !== html || !lastRewrite.rewritten) {
    const Scratch = quill.constructor as typeof Quill
    const scratch = new Scratch(document.createElement('div'), { formats: ALLOWED_FORMATS })
    scratch.setContents(scratch.clipboard.convert({ html }))
    lastRewrite = { html, rewritten: scratch.getSemanticHTML() }
  }
  return lastRewrite.rewritten
}

defineExpose({ asRewritten })
</script>

<template>
  <div :id="id" class="rich-description-editor-wrap">
  <Editor
    v-model="value"
    :formats="ALLOWED_FORMATS"
    :aria-label="ariaLabel"
    editorStyle="min-height: 8rem"
    class="rich-description-editor"
    @load="onLoad"
  >
    <template #toolbar>
      <span class="ql-formats">
        <select class="ql-header" :aria-label="ariaLabel">
          <option value="1"></option>
          <option value="2"></option>
          <option value="3"></option>
          <option selected></option>
        </select>
      </span>
      <span class="ql-formats">
        <button class="ql-bold" type="button"></button>
        <button class="ql-italic" type="button"></button>
        <button class="ql-underline" type="button"></button>
        <button class="ql-strike" type="button"></button>
      </span>
      <span class="ql-formats">
        <button class="ql-list" value="ordered" type="button"></button>
        <button class="ql-list" value="bullet" type="button"></button>
      </span>
      <span class="ql-formats">
        <button class="ql-blockquote" type="button"></button>
        <button class="ql-code-block" type="button"></button>
        <button class="ql-link" type="button"></button>
      </span>
      <span class="ql-formats">
        <button class="ql-clean" type="button"></button>
      </span>
    </template>
  </Editor>
  </div>
</template>

<style scoped>
.rich-description-editor :deep(.ql-editor) {
  font-size: 0.95rem;
  color: var(--p-text-color);
}

/* Fix double list markers (#70). PrimeVue's `primevue/editor` ships Quill-1-era
   list CSS (in @layer primevue) that draws the marker on `.ql-editor ol/ul > li::before`.
   The runtime is Quill 2, which uses a different model: BOTH ordered and bullet lists
   render as <ol> with `<li data-list="ordered|bullet">`, and Quill's own (unlayered)
   CSS draws the marker on the injected `.ql-ui::before` span. Both pseudo-elements
   then render at once — e.g. a bullet item shows PrimeVue's "1." AND Quill's "•".
   Suppress PrimeVue's `li::before` marker so only Quill 2's `.ql-ui::before` remains
   (ordered = numbers, bullet = dots). This scoped rule is unlayered, so it wins over
   the layered PrimeVue rule regardless of specificity. Verified against real Quill 2
   output in Chromium. */
.rich-description-editor :deep(.ql-editor ol > li::before),
.rich-description-editor :deep(.ql-editor ul > li::before) {
  content: none;
}

/* The Quill "snow" theme hardcodes light-theme colours (#444 icons, #fff
   popovers, #06c links and chosen items). Map the toolbar, its overlays and the
   content onto the app's semantic tokens so the editor stays legible in dark
   mode. Quill's rules are unlayered, so they also beat the tokens PrimeVue
   assigns, and every state they colour needs its own rule here. */
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow),
.dark-mode .rich-description-editor :deep(.ql-container.ql-snow) {
  border-color: var(--p-content-border-color);
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-stroke) {
  stroke: var(--p-text-color);
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-fill) {
  fill: var(--p-text-color);
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-picker) {
  color: var(--p-text-color);
}
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-picker .ql-picker-options) {
  background-color: var(--p-content-background);
  border-color: var(--p-content-border-color);
}
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-expanded .ql-picker-label) {
  color: var(--p-text-muted-color);
  border-color: var(--p-content-border-color);
}
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-expanded .ql-picker-label .ql-stroke) {
  stroke: var(--p-text-muted-color);
}
/* Has to stay below the opened label: an opened label can be hovered too. */
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-picker-label:hover),
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-picker .ql-picker-label.ql-active),
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-picker-item:hover),
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-picker-item.ql-selected) {
  color: var(--p-primary-color);
}
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow button:is(:hover, :focus, .ql-active) .ql-stroke),
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow .ql-picker-label:is(:hover, .ql-active) .ql-stroke) {
  stroke: var(--p-primary-color);
}
.dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow button:is(:hover, :focus, .ql-active) .ql-fill) {
  fill: var(--p-primary-color);
}
/* A touch screen keeps the last tapped button hovered. Quill takes the colour
   back there, or a format that was just switched off would still look on. */
@media (pointer: coarse) {
  .dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow button:hover:not(.ql-active) .ql-stroke) {
    stroke: var(--p-text-color);
  }
  .dark-mode .rich-description-editor :deep(.ql-toolbar.ql-snow button:hover:not(.ql-active) .ql-fill) {
    fill: var(--p-text-color);
  }
}
.dark-mode .rich-description-editor :deep(.ql-snow a) {
  color: var(--p-primary-color);
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-tooltip) {
  background-color: var(--p-content-background);
  border-color: var(--p-content-border-color);
  color: var(--p-text-color);
  box-shadow: none;
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-tooltip input[type='text']) {
  background-color: var(--p-content-background);
  border-color: var(--p-content-border-color);
  color: var(--p-text-color);
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-tooltip input[type='text']::placeholder) {
  color: var(--p-text-muted-color);
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-tooltip a.ql-action::after) {
  border-right-color: var(--p-content-border-color);
}
.dark-mode .rich-description-editor :deep(.ql-snow .ql-editor blockquote) {
  border-left-color: var(--p-content-border-color);
}
/* Check lists have no button, but typing "[ ] " starts one. */
.dark-mode .rich-description-editor :deep(.ql-editor li[data-list='checked'] > .ql-ui),
.dark-mode .rich-description-editor :deep(.ql-editor li[data-list='unchecked'] > .ql-ui) {
  color: var(--p-text-muted-color);
}
</style>
