<script setup lang="ts">
import { camelize, computed, provide, reactive, ref, toHandlerKey, type VNodeChild } from 'vue'
import Button from 'primevue/button'
import type { GalleryState } from './types'

const props = defineProps<{ component: string; state: GalleryState }>()

if (props.state.provide) provide(...props.state.provide)

const bound = reactive({ ...props.state.props })
const instance = ref<unknown>(null)
const lastEvent = ref('')

function describe(value: unknown): string {
  if (value && typeof value === 'object') return 'id' in value ? String(value.id) : '…'
  return String(value)
}

// Every event the component declares is shown below it, and an `update:` event is applied to its
// prop, so a controlled field behaves as it does in a page.
const declared = (props.state.component as { emits?: string[] | Record<string, unknown> }).emits ?? []
const listeners = Object.fromEntries(
  (Array.isArray(declared) ? declared : Object.keys(declared)).map((name) => [
    toHandlerKey(camelize(name)),
    (...args: unknown[]) => {
      const shown = args.filter((arg) => !(arg instanceof Event)).map(describe)
      lastEvent.value = `${name}(${shown.join(', ')})`
      if (name.startsWith('update:')) bound[name.slice('update:'.length)] = args[0]
      props.state.on?.[name]?.(bound, ...(args as never[]))
    },
  ]),
)
const attributes = computed(() => ({ ...bound, ...listeners }))

// A slot's content, as something `<component :is>` accepts.
const slotComponents = Object.entries(props.state.slots ?? {}).map(([name, render]) => ({
  name,
  component: (): VNodeChild => render(),
}))
</script>

<template>
  <article class="gallery-example" :data-example="`${component} / ${state.name}`">
    <header class="gallery-example-head">
      <h3>{{ state.name }}</h3>
      <Button
        v-if="state.trigger"
        class="gallery-trigger"
        size="small"
        severity="secondary"
        :label="state.trigger.label"
        @click="(event: Event) => state.trigger!.run({ props: bound, instance, event })"
      />
      <output class="gallery-event">{{ lastEvent }}</output>
    </header>
    <div class="gallery-stage">
      <component :is="state.component" ref="instance" v-bind="attributes">
        <template v-for="slot in slotComponents" #[slot.name] :key="slot.name">
          <component :is="slot.component" />
        </template>
      </component>
    </div>
  </article>
</template>

<style scoped>
.gallery-example {
  border: 1px solid var(--p-content-border-color);
  border-radius: var(--teedy-radius-md);
  min-width: 0;
}

.gallery-example-head {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-md);
  padding: var(--teedy-space-sm) var(--teedy-space-md);
  border-bottom: 1px solid var(--p-content-border-color);
}

.gallery-example-head h3 {
  margin: 0;
  font-size: var(--teedy-font-size-sm);
}

.gallery-event {
  margin-left: auto;
  font-family: monospace;
  font-size: var(--teedy-font-size-xs);
}

.gallery-stage {
  padding: var(--teedy-space-lg);
  overflow-x: auto;
}
</style>
