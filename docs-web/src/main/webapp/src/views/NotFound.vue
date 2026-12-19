<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import EmptyState from '../components/EmptyState.vue'
import { useTagFilterStore } from '../stores/tagFilter'

const { t } = useI18n()
const tf = useTagFilterStore()
</script>

<template>
  <div class="not-found-page">
    <h1>{{ t('ui.not_found.title') }}</h1>
    <EmptyState icon="pi pi-compass" :message="t('ui.not_found.message')">
      <!-- A real link rather than a button, so it can be opened in a new tab like any other. -->
      <router-link :to="tf.listAsLeft()" class="p-button p-button-outlined not-found-link">
        <i class="pi pi-arrow-left" aria-hidden="true" />
        <span>{{ t('ui.back_to_documents') }}</span>
      </router-link>
    </EmptyState>
  </div>
</template>

<style scoped>
.not-found-page {
  padding: 2rem 1rem;
}

.not-found-page h1 {
  margin: 0;
  text-align: center;
  font-size: 1.5rem;
}

.not-found-link {
  gap: 0.5rem;
  text-decoration: none;
}
</style>
