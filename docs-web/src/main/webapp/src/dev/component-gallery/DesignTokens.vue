<script setup lang="ts">
import tokensCss from '../../assets/teedy-tokens.css?raw'

// Read from the stylesheet, so a new token appears here without being listed.
const names = [...new Set(tokensCss.match(/--teedy-[\w-]+(?=:)/g))]

const SCALES: Record<string, (value: string) => Record<string, string>> = {
  '--teedy-font-size-': (value) => ({ fontSize: value }),
  '--teedy-space-': (value) => ({ width: value, height: value, background: 'var(--p-primary-color)' }),
  '--teedy-file-card-': (value) => ({ width: value, height: value, background: 'var(--p-primary-color)' }),
  '--teedy-document-': (value) => ({ width: value, height: value, background: 'var(--p-primary-color)' }),
  '--teedy-radius': (value) => ({ borderRadius: value, border: '1px solid currentColor' }),
  '--teedy-elevation-': (value) => ({ boxShadow: value }),
  '--teedy-focus-ring-offset': (value) => ({ outline: 'var(--teedy-focus-ring)', outlineOffset: value }),
  '--teedy-focus-ring': (value) => ({ outline: value }),
  '--teedy-duration-': () => ({}),
}

const groupOf = (name: string) => Object.keys(SCALES).find((prefix) => name.startsWith(prefix))
const scales = names
  .filter((name) => groupOf(name))
  .map((name) => ({ name, style: SCALES[groupOf(name)!](`var(${name})`), isType: name.includes('font-size') }))
// A `-text` colour is only meaningful on the `-bg` colour of the same name.
const pairs = names
  .filter((name) => name.endsWith('-bg'))
  .map((name) => name.slice(0, -'-bg'.length))
const colours = names.filter((name) => !groupOf(name) && !pairs.some((pair) => name.startsWith(`${pair}-`)))

const declarations = (name: string) =>
  [...tokensCss.matchAll(new RegExp(`${name}:\\s*([^;]+);`, 'g'))].map((match) => match[1]).join(' | ')
const SAMPLE = 'Sample'
</script>

<template>
  <div class="token-groups">
    <ul class="token-list">
      <li v-for="pair in pairs" :key="pair" data-token>
        <span
          class="token-pair"
          :style="{ background: `var(${pair}-bg)`, color: `var(${pair}-text)` }"
        >{{ SAMPLE }}</span>
        <code>{{ `${pair}-bg / -text` }}</code>
      </li>
      <li v-for="name in colours" :key="name" data-token>
        <span class="token-swatch" :style="{ background: `var(${name})` }" />
        <code>{{ name }}</code>
      </li>
    </ul>
    <ul class="token-list">
      <li v-for="token in scales" :key="token.name" data-token>
        <span :class="token.isType ? undefined : 'token-swatch'" :style="token.style">{{
          token.isType ? SAMPLE : ''
        }}</span>
        <code>{{ token.name }}: {{ declarations(token.name) }}</code>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.token-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(22rem, 1fr));
  gap: var(--teedy-space-xl);
}

.token-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.token-list li {
  display: flex;
  align-items: center;
  gap: var(--teedy-space-md);
  padding: var(--teedy-space-sm);
  font-size: var(--teedy-font-size-sm);
}

.token-swatch {
  display: inline-block;
  flex-shrink: 0;
  width: 2rem;
  height: 2rem;
}

.token-pair {
  padding: var(--teedy-space-xs) var(--teedy-space-sm);
}
</style>
