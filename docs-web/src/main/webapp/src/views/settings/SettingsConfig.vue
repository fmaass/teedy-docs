<script setup lang="ts">
import { reactive, ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { queryKeys, tagCountKeys } from '../../api/queryKeys'
import api from '../../api/client'
import { getSmtpConfig, saveSmtpConfig, smtpEnvManagedFields, cleanStorage, cleanStorageDryRun, saveFooterLinks, type AppInfo, type SmtpConfig, type SmtpEnvManagedField, type FooterLink } from '../../api/app'
import { languageOptions } from '../../constants/languages'
import { formatFileSize } from '../../utils/formatters'
import { useAppInfo, useInvalidateAppInfo } from '../../composables/useAppInfo'
import { useBrand } from '../../composables/useThemeBranding'
import Select from 'primevue/select'
import ToggleSwitch from 'primevue/toggleswitch'
import InputText from 'primevue/inputtext'
import InputNumber from 'primevue/inputnumber'
import Password from 'primevue/password'
import Button from 'primevue/button'
import Card from 'primevue/card'
import { useToast } from 'primevue/usetoast'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useLeaveGuard } from '../../composables/useLeaveGuard'
import { pageShell } from '../../shellPreference'
import { useKeptNote, useSaveFailure } from '../../composables/useSaveFailure'
import { storedAfterSave, useStoredSettings } from '../../composables/useStoredSettings'

const { t } = useI18n()
const saveFailed = useSaveFailure()
const keptNote = useKeptNote()
const languageChoices = computed(() => languageOptions())
const toast = useToast()
const { confirmDanger } = useConfirmDanger()
const queryClient = useQueryClient()
const invalidateAppInfo = useInvalidateAppInfo()
// #256: the OCR hint names the instance rather than the product. Shared theme query — the
// same cache entry the sidebar and About dialog already read, so no extra request.
const { brandName } = useBrand()
// The new shell says which cards apply at once and asks before unsaved cards are left. The old shell
// keeps its behaviour and its screenshots.
const isNewShell = pageShell() === 'new'
// Created once every card's values exist; each card reports what is stored as it learns it.
let leaveGuard: ReturnType<typeof useLeaveGuard> | undefined

const defaultLanguage = ref('eng')
const tagSearchMode = ref('PREFIX')
const ocrEnabled = ref(true)
const maxUploadSize = ref(0)

const { data: appConfig, isSuccess: appSuccess, isFetchedAfterMount: appFetched } = useAppInfo({ fresh: true })
const appQuery = { data: appConfig, isSuccess: appSuccess, isFetchedAfterMount: appFetched }

// Each read replaces only the fields the admin has not changed (useStoredSettings), so the refetch
// after an OCR toggle or a save keeps unsaved edits. The OCR toggle reconciles from the server on every
// read: it has no Save button and relies on the refetch to confirm the persisted state (and the error
// path restores it). maxUploadSize is read-only (env-driven).
const generalSettings = useStoredSettings({
  query: appQuery,
  read: (config: AppInfo) => ({
    language: config.default_language || 'eng',
    tagSearchMode: config.tag_search_mode || 'PREFIX',
  }),
  values: general,
  apply: (changes) => {
    if (changes.language !== undefined) defaultLanguage.value = changes.language
    if (changes.tagSearchMode !== undefined) tagSearchMode.value = changes.tagSearchMode
  },
  onStored: (stored) => leaveGuard?.setSaved({ general: stored }),
})
const appLoaded = generalSettings.loaded
watch(appConfig, (config) => {
  if (!config) return
  maxUploadSize.value = config.max_upload_size || 524288000
  ocrEnabled.value = config.ocr_enabled !== false
}, { immediate: true })

const searchModes = computed(() => [
  { label: t('ui.config.prefix_match'), value: 'PREFIX' },
  { label: t('ui.config.exact_match'), value: 'EXACT' },
])

function general() {
  return { language: defaultLanguage.value, tagSearchMode: tagSearchMode.value }
}

const { mutate: saveConfig, isPending: saving } = useMutation({
  onMutate: () => general(),
  mutationFn: () => {
    const params = new URLSearchParams()
    params.set('default_language', defaultLanguage.value)
    params.set('tag_search_mode', tagSearchMode.value)
    return api.post('/app/config', params)
  },
  onSuccess: (_data, _vars, sent) => {
    generalSettings.record(sent)
    invalidateAppInfo()
    toast.add({ severity: 'success', summary: t('ui.config.config_saved'), life: 2000 })
  },
  onError: (error) => {
    saveFailed(t('ui.config.failed_save'), error)
  },
})

const { mutate: toggleOcr, isPending: togglingOcr } = useMutation({
  mutationFn: (enabled: boolean) => {
    const params = new URLSearchParams()
    params.set('enabled', String(enabled))
    return api.post('/app/ocr', params)
  },
  onSuccess: () => {
    invalidateAppInfo()
    toast.add({ severity: 'success', summary: ocrEnabled.value ? t('ui.config.ocr_enabled') : t('ui.config.ocr_disabled'), life: 2000 })
  },
  onError: (error) => {
    ocrEnabled.value = !ocrEnabled.value
    saveFailed(t('ui.config.ocr_toggle_failed'), error)
  },
})

function handleOcrToggle(val: boolean) {
  ocrEnabled.value = val
  toggleOcr(val)
}

// --- SMTP configuration ---
// The password is write-only: the GET never returns it (and there is NO password_set
// flag). We keep the field blank and show a "leave blank to keep" hint unconditionally.
const smtp = reactive<SmtpConfig>({ hostname: '', port: null, username: '', password: '', from: '' })

// Fields the backend OMITTED from the GET response are managed by a DOCS_SMTP_*
// environment variable (absent key), as opposed to present-but-null (unset,
// editable). Env-managed fields render disabled — a value typed there would be
// saved to the DB but silently shadowed by the env var at runtime.
const smtpEnvManaged = ref<Set<SmtpEnvManagedField>>(new Set())
const SMTP_ENV_MANAGED_FIELDS: SmtpEnvManagedField[] = ['hostname', 'port', 'username']
const SMTP_ENV_VAR: Record<SmtpEnvManagedField, string> = {
  hostname: 'DOCS_SMTP_HOSTNAME',
  port: 'DOCS_SMTP_PORT',
  username: 'DOCS_SMTP_USERNAME',
}

const { data: smtpConfig, isSuccess: smtpSuccess, isFetchedAfterMount: smtpFetched } = useQuery({
  queryKey: ['smtp-config'],
  queryFn: () => getSmtpConfig(),
  refetchOnMount: 'always',
})

const smtpSettings = useStoredSettings({
  query: { data: smtpConfig, isSuccess: smtpSuccess, isFetchedAfterMount: smtpFetched },
  read: (config: SmtpConfig) => ({
    hostname: config.hostname ?? '',
    port: config.port ?? null,
    username: config.username ?? '',
    password: '',
    from: config.from ?? '',
  }),
  values: () => ({ ...smtp }),
  apply: (changes) => Object.assign(smtp, changes),
  onStored: (stored) => leaveGuard?.setSaved({ smtp: stored }),
})
const smtpLoaded = smtpSettings.loaded
watch(smtpConfig, (config) => config && (smtpEnvManaged.value = smtpEnvManagedFields(config)), { immediate: true })

// The server keeps these when they are sent empty, so the form leaves them out then.
const SMTP_KEEP_ON_EMPTY = ['hostname', 'port', 'username', 'from'] as const
const SMTP_LABELS: Record<(typeof SMTP_KEEP_ON_EMPTY)[number], string> = {
  hostname: 'ui.smtp.hostname',
  port: 'ui.smtp.port',
  username: 'ui.smtp.username',
  from: 'ui.smtp.from',
}

// Never POST an env-managed field: its input is disabled/blank, and the value shown to the admin is
// the env var's, not whatever might linger in the DB.
function smtpPayload(): SmtpConfig {
  const payload: SmtpConfig = { ...smtp }
  for (const field of smtpEnvManaged.value) {
    delete payload[field]
  }
  return payload
}

const { mutate: saveSmtp, isPending: savingSmtp } = useMutation({
  // Without the password: what a save remembers must not keep a secret.
  onMutate: () => ({ ...smtpPayload(), password: '' }),
  mutationFn: () => saveSmtpConfig(smtpPayload()),
  onSuccess: (_data, _vars, sent) => {
    // Clear the just-typed secret so it is not left in memory or re-sent on the next save.
    smtp.password = ''
    const { stored, kept } = storedAfterSave(smtpSettings.stored(), sent, SMTP_KEEP_ON_EMPTY)
    smtpSettings.record({ ...stored, password: '' })
    // An emptied field the server kept shows its stored value again, rather than claiming it was emptied.
    if (isNewShell && kept.length > 0) {
      for (const key of kept) Object.assign(smtp, { [key]: stored[key] })
      keptNote(kept.map((key) => t(SMTP_LABELS[key as keyof typeof SMTP_LABELS])))
    }
    toast.add({ severity: 'success', summary: t('ui.smtp.saved'), life: 2000 })
  },
  onError: (error) => {
    saveFailed(t('ui.smtp.failed_save'), error)
  },
})

// --- Footer / imprint links ---
// A configurable list (max 5) of {label, url} links rendered in the app shell footer
// AND on the login screen (EU imprint reachability). Seeded once from app-info so the
// invalidation-triggered refetch does not clobber unsaved edits.
const MAX_FOOTER_LINKS = 5
const footerLinks = ref<FooterLink[]>([])
function footer() {
  return footerLinks.value.map((l) => ({ label: l.label, url: l.url }))
}
const footerSettings = useStoredSettings({
  query: appQuery,
  read: (config: AppInfo) => ({ links: (config.footer_links ?? []).map((l) => ({ label: l.label, url: l.url })) }),
  values: () => ({ links: footer() }),
  apply: (changes) => {
    if (changes.links) footerLinks.value = changes.links.map((l) => ({ ...l }))
  },
  onStored: (stored) => leaveGuard?.setSaved({ footer: stored.links }),
})
// The list is stored whole, so an edit made before the fresh read would send the old list back over
// rows changed or added elsewhere. The new shell keeps it locked until then; the old shell keeps how it
// looks while loading.
const footerLocked = computed(() => isNewShell && !footerSettings.loaded.value)

function addFooterLink() {
  if (footerLinks.value.length >= MAX_FOOTER_LINKS) return
  footerLinks.value.push({ label: '', url: '' })
}
function removeFooterLink(index: number) {
  footerLinks.value.splice(index, 1)
}

const { mutate: saveFooter, isPending: savingFooter } = useMutation({
  onMutate: () => footer(),
  // Persist only fully-filled rows so a half-typed row does not trip server validation;
  // an all-empty list clears the config.
  mutationFn: () =>
    saveFooterLinks(
      footerLinks.value
        .map((l) => ({ label: l.label.trim(), url: l.url.trim() }))
        .filter((l) => l.label !== '' || l.url !== ''),
    ),
  onSuccess: (_data, _vars, sent) => {
    footerSettings.record({ links: sent })
    invalidateAppInfo()
    toast.add({ severity: 'success', summary: t('ui.config.footer_links_saved'), life: 2000 })
  },
  onError: (error) => {
    saveFailed(t('ui.config.footer_links_failed'), error)
  },
})

if (isNewShell) {
  leaveGuard = useLeaveGuard({
    values: () => ({ general: general(), smtp: { ...smtp }, footer: footer() }),
    running: () => saving.value || savingSmtp.value || savingFooter.value,
  })
}

const reindexing = ref(false)
const cleaningStorage = ref(false)

async function handleCleanStorage() {
  // First fetch a side-effect-free dry-run preview so the confirm can state exactly how many
  // files would be deleted and how much space reclaimed BEFORE anything is mutated.
  cleaningStorage.value = true
  let preview
  try {
    preview = await cleanStorageDryRun()
  } catch {
    toast.add({ severity: 'error', summary: t('ui.config.clean_storage_preview_failed'), life: 3000 })
    cleaningStorage.value = false
    return
  }
  cleaningStorage.value = false

  const summary = t('ui.config.clean_storage_summary', {
    count: preview.total,
    size: formatFileSize(preview.reclaimed_bytes),
  })

  confirmDanger({
    message: preview.total === 0 ? t('ui.config.clean_storage_nothing') : summary,
    header: t('ui.config.clean_storage_header'),
    icon: 'pi pi-exclamation-triangle',
    accept: async () => {
      cleaningStorage.value = true
      try {
        const result = await cleanStorage()
        toast.add({
          severity: 'success',
          summary: t('ui.config.clean_storage_done'),
          detail: t('ui.config.clean_storage_summary', {
            count: result.file_count,
            size: formatFileSize(result.bytes),
          }),
          life: 5000,
        })
        invalidateAppInfo()
        // The cleanup also deletes orphan tags and unlinks them from surviving documents, so the
        // tag list and every cached tag count are stale (TEEDY-237).
        queryClient.invalidateQueries({ queryKey: queryKeys.tags() })
        for (const key of tagCountKeys) queryClient.invalidateQueries({ queryKey: key })
      } catch {
        toast.add({ severity: 'error', summary: t('ui.config.clean_storage_failed'), life: 3000 })
      } finally {
        cleaningStorage.value = false
      }
    },
  })
}

function handleReindex() {
  confirmDanger({
    message: t('ui.config.rebuild_confirm'),
    header: t('ui.config.rebuild_header'),
    icon: 'pi pi-exclamation-triangle',
    accept: async () => {
      reindexing.value = true
      try {
        await api.post('/app/batch/reindex')
        toast.add({ severity: 'success', summary: t('ui.config.rebuild_started'), life: 3000 })
      } catch {
        toast.add({ severity: 'error', summary: t('ui.config.rebuild_failed'), life: 3000 })
      } finally {
        reindexing.value = false
      }
    },
  })
}
</script>

<template>
  <div class="config-settings">
    <h1 class="settings-title">{{ t('ui.config.title') }}</h1>

    <Card class="mb-4" style="max-width: 520px"><template #content>
      <h3>{{ t('ui.config.general') }}</h3>
      <div class="form-field">
        <label for="cfg-language">{{ t('ui.config.default_language') }}</label>
        <Select v-model="defaultLanguage" inputId="cfg-language" :options="languageChoices" optionLabel="label" optionValue="value" class="w-full" filter />
      </div>
      <div class="form-field">
        <label for="cfg-tag-search">{{ t('ui.config.tag_search_mode') }}</label>
        <Select v-model="tagSearchMode" inputId="cfg-tag-search" :options="searchModes" optionLabel="label" optionValue="value" class="w-full" />
      </div>
      <div class="form-field">
        <label>{{ t('ui.config.max_upload_size') }}</label>
        <div class="read-only-value">{{ formatFileSize(maxUploadSize) }}</div>
        <small class="field-hint">{{ t('ui.config.max_upload_env_hint', { env: 'DOCS_MAX_UPLOAD_SIZE' }) }}</small>
      </div>
      <!-- In the new shell a card is saved only once its settings are read; before, it would send its defaults over them. -->
      <Button :label="t('save')" icon="pi pi-check" :loading="saving" :disabled="isNewShell && !appLoaded" @click="saveConfig()" />
    </template></Card>

    <Card class="mb-4" style="max-width: 520px"><template #content>
      <h3>{{ t('ui.config.ocr_title') }}</h3>
      <p class="section-hint">
        {{ t('ui.config.ocr_hint', { brand: brandName }) }}
      </p>
      <p v-if="isNewShell" class="section-hint">{{ t('ui.settings.applies_at_once') }}</p>
      <div class="ocr-toggle">
        <ToggleSwitch
          :ariaLabel="t('ui.config.ocr_title')"
          :modelValue="ocrEnabled"
          @update:modelValue="handleOcrToggle"
          :disabled="togglingOcr"
        />
        <span>{{ ocrEnabled ? t('ui.config.ocr_enabled') : t('ui.config.ocr_disabled') }}</span>
      </div>
    </template></Card>

    <Card class="mb-4" style="max-width: 520px"><template #content>
      <h3>{{ t('ui.smtp.title') }}</h3>
      <p class="section-hint">{{ t('ui.smtp.hint') }}</p>
      <div class="form-field">
        <label for="smtp-hostname">{{ t('ui.smtp.hostname') }}</label>
        <InputText id="smtp-hostname" v-model="smtp.hostname" class="w-full" :disabled="smtpEnvManaged.has('hostname')" />
        <small v-if="smtpEnvManaged.has('hostname')" class="field-hint">{{ t('ui.smtp.env_managed', { env: SMTP_ENV_VAR.hostname }) }}</small>
      </div>
      <div class="form-field">
        <label for="smtp-port">{{ t('ui.smtp.port') }}</label>
        <InputNumber inputId="smtp-port" v-model="smtp.port" :useGrouping="false" class="w-full" :min="0" :disabled="smtpEnvManaged.has('port')" />
        <small v-if="smtpEnvManaged.has('port')" class="field-hint">{{ t('ui.smtp.env_managed', { env: SMTP_ENV_VAR.port }) }}</small>
      </div>
      <div class="form-field">
        <label for="smtp-from">{{ t('ui.smtp.from') }}</label>
        <InputText id="smtp-from" v-model="smtp.from" class="w-full" />
      </div>
      <div class="form-field">
        <label for="smtp-username">{{ t('ui.smtp.username') }}</label>
        <InputText id="smtp-username" v-model="smtp.username" :autocomplete="'off'" class="w-full" :disabled="smtpEnvManaged.has('username')" />
        <small v-if="smtpEnvManaged.has('username')" class="field-hint">{{ t('ui.smtp.env_managed', { env: SMTP_ENV_VAR.username }) }}</small>
      </div>
      <div class="form-field">
        <label for="smtp-password">{{ t('ui.smtp.password') }}</label>
        <Password inputId="smtp-password" v-model="smtp.password" :feedback="false" toggleMask :inputProps="{ autocomplete: 'new-password', name: 'smtp-password' }" :placeholder="t('ui.smtp.password_keep')" inputClass="w-full" class="w-full" />
        <small class="field-hint">{{ t('ui.smtp.password_keep') }}</small>
      </div>
      <Button :label="t('save')" icon="pi pi-check" :loading="savingSmtp" :disabled="isNewShell && !smtpLoaded" @click="saveSmtp()" />
    </template></Card>

    <Card class="mb-4" style="max-width: 520px"><template #content>
      <h3>{{ t('ui.config.footer_links_title') }}</h3>
      <p class="section-hint">{{ t('ui.config.footer_links_hint') }}</p>
      <div v-for="(link, index) in footerLinks" :key="index" class="footer-link-row">
        <InputText
          v-model="link.label"
          :placeholder="t('ui.config.footer_links_label')"
          :maxlength="40"
          class="footer-link-label"
          :disabled="footerLocked"
        />
        <InputText
          v-model="link.url"
          :placeholder="t('ui.config.footer_links_url')"
          :maxlength="500"
          class="footer-link-url"
          :disabled="footerLocked"
        />
        <Button
          icon="pi pi-trash"
          severity="danger"
          text
          :aria-label="t('ui.config.footer_links_remove')"
          :disabled="footerLocked"
          @click="removeFooterLink(index)"
        />
      </div>
      <p v-if="footerLinks.length === 0" class="section-hint footer-links-empty">
        {{ t('ui.config.footer_links_empty') }}
      </p>
      <div class="footer-links-actions">
        <Button
          :label="t('ui.config.footer_links_add')"
          icon="pi pi-plus"
          severity="secondary"
          outlined
          :disabled="footerLocked || footerLinks.length >= MAX_FOOTER_LINKS"
          @click="addFooterLink"
        />
        <Button :label="t('save')" icon="pi pi-check" :loading="savingFooter" :disabled="footerLocked" @click="saveFooter()" />
      </div>
    </template></Card>

    <Card class="mb-4 danger-zone" style="max-width: 520px"><template #content>
      <h3 class="danger-zone-title"><i class="pi pi-exclamation-triangle" aria-hidden="true" />{{ t('ui.config.maintenance') }}</h3>
      <p class="section-hint">
        {{ t('ui.config.maintenance_hint') }}
      </p>
      <div class="maintenance-actions">
        <Button
          :label="t('ui.config.rebuild_index')"
          icon="pi pi-sync"
          severity="danger"
          outlined
          :loading="reindexing"
          @click="handleReindex"
        />
        <Button
          :label="t('ui.config.clean_storage')"
          icon="pi pi-trash"
          severity="danger"
          outlined
          :loading="cleaningStorage"
          @click="handleCleanStorage"
        />
      </div>
      <p class="section-hint clean-storage-hint">{{ t('ui.config.clean_storage_hint') }}</p>
    </template></Card>
  </div>
</template>

<style scoped>
h3 { margin: 0 0 1rem; font-size: 1.125rem; }
.form-field {
  margin-bottom: 1rem;
}
.form-field label {
  display: block;
  margin-bottom: 0.375rem;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--p-text-color);
}
.section-hint {
  margin: 0 0 1rem;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
  line-height: 1.5;
}
.read-only-value {
  font-size: 0.875rem;
  font-weight: 600;
  color: var(--p-text-color);
}
.field-hint {
  display: block;
  margin-top: 0.25rem;
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}
.field-hint code {
  font-size: 0.7rem;
  background: var(--p-content-hover-background);
  padding: 0.1rem 0.3rem;
  border-radius: 3px;
}
.ocr-toggle {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.875rem;
  font-weight: 500;
}
.maintenance-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
}
.clean-storage-hint {
  margin: 0.75rem 0 0;
}
/* Danger zone: the destructive maintenance actions (reindex, clean storage) are
   visually fenced with a red-tinted border + warning-coloured heading so an admin
   registers the block as irreversible before acting. */
.danger-zone {
  border: 1px solid var(--p-red-400, #f87171);
}
.danger-zone-title {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  color: var(--p-red-500, #ef4444);
}
.footer-link-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}
.footer-link-label {
  flex: 0 0 35%;
  min-width: 0;
}
.footer-link-url {
  flex: 1 1 auto;
  min-width: 0;
}
.footer-links-empty {
  margin: 0 0 0.75rem;
}
.footer-links-actions {
  display: flex;
  gap: 0.75rem;
  margin-top: 0.5rem;
}
.w-full {
  width: 100%;
}
</style>
