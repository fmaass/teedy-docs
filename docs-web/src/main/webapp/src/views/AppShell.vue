<script setup lang="ts">
import { readShell } from '../shellPreference'
import AppLayout from './AppLayout.vue'
import NewShell from './shell/NewShell.vue'

// Chosen once and not reactive: exchanging the shell under a running screen would destroy that screen
// with everything unsaved in it. A change of the preference therefore comes with a fresh document.
// Both are imported directly, because a shell that loads later would leave a moment in which the
// router has arrived and nothing is on screen.
const shell = readShell() === 'new' ? NewShell : AppLayout
</script>

<template>
  <component :is="shell" />
</template>
