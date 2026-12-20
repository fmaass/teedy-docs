<script setup lang="ts">
import { reactive, ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQuery, useMutation } from '@tanstack/vue-query'
import { getInboxConfig, saveInboxConfig, testInbox, type InboxConfig } from '../../api/app'
import { isSaveAndTestDisabled, runSaveThenTest, SaveThenTestError } from '../../utils/inboxTestFlow'
import { useInboxTestResult } from '../../composables/useInboxTestResult'
import { useSurroundingShell } from '../../composables/useSurroundingShell'
import Card from 'primevue/card'
import ToggleSwitch from 'primevue/toggleswitch'
import InputText from 'primevue/inputtext'
import InputNumber from 'primevue/inputnumber'
import Password from 'primevue/password'
import Button from 'primevue/button'
import Message from 'primevue/message'
import { useToast } from 'primevue/usetoast'
import { useLeaveGuard } from '../../composables/useLeaveGuard'
import { pageShell } from '../../shellPreference'
import { useKeptNote, useSaveFailure } from '../../composables/useSaveFailure'
import { storedAfterSave, useStoredSettings } from '../../composables/useStoredSettings'

const { t } = useI18n()
const saveFailed = useSaveFailure()
const toast = useToast()
// The page has the name its entry in the navigation has, and that one is new only in the new shell.
const isRenamed = useSurroundingShell() !== undefined
const isNewShell = pageShell() === 'new'
const keptNote = useKeptNote()

// The IMAP password is write-only: the GET never returns it and there is no
// password_set flag. Keep the field blank and show a "leave blank to keep" hint.
const form = reactive<InboxConfig>({
  enabled: false,
  autoTagsEnabled: false,
  deleteImported: false,
  emlAttach: false,
  starttls: true,
  hostname: '',
  port: 993,
  username: '',
  password: '',
  folder: 'INBOX',
  tag: '',
})

// The new shell asks before unsaved settings are left; the old shell keeps its behaviour. Created once
// the form exists, and told what is stored whenever that is learnt.
let leaveGuard: ReturnType<typeof useLeaveGuard> | undefined

const { data: inboxConfig, isLoading, isSuccess, isFetchedAfterMount } = useQuery({
  queryKey: ['inbox-config'],
  queryFn: () => getInboxConfig(),
  refetchOnMount: 'always',
})

// The server keeps these when they are sent empty, so the form leaves them out then.
const KEEP_ON_EMPTY = ['hostname', 'port', 'username', 'folder'] as const
const LABELS: Record<(typeof KEEP_ON_EMPTY)[number], string> = {
  hostname: 'ui.inbox.hostname',
  port: 'ui.inbox.port',
  username: 'ui.inbox.username',
  folder: 'ui.inbox.folder',
}

const settings = useStoredSettings({
  query: { data: inboxConfig, isSuccess, isFetchedAfterMount },
  read: (config: InboxConfig): InboxConfig => ({
    enabled: config.enabled === true,
    autoTagsEnabled: config.autoTagsEnabled === true,
    deleteImported: config.deleteImported === true,
    emlAttach: config.emlAttach === true,
    starttls: config.starttls !== false,
    hostname: config.hostname ?? '',
    port: config.port ?? 993,
    username: config.username ?? '',
    password: '',
    folder: config.folder ?? 'INBOX',
    tag: config.tag ?? '',
  }),
  values: () => ({ ...form }),
  apply: (changes) => Object.assign(form, changes),
  onStored: (stored) => leaveGuard?.setSaved(stored),
})
const loaded = settings.loaded

const { mutateAsync: saveAsync, isPending: saving } = useMutation({
  // Without the password: what a save remembers must not keep a secret.
  onMutate: () => ({ ...form, password: '' }),
  mutationFn: () => saveInboxConfig({ ...form }),
  onSuccess: (_data, _vars, sent) => {
    const { stored, kept } = storedAfterSave(settings.stored(), sent, KEEP_ON_EMPTY)
    settings.record(stored)
    // An emptied field the server kept shows its stored value again, rather than claiming it was emptied.
    if (isNewShell && kept.length > 0) {
      mutateSilently(() => Object.assign(form, Object.fromEntries(kept.map((key) => [key, stored[key]]))))
      keptNote(kept.map((key) => t(LABELS[key as keyof typeof LABELS])))
    }
  },
})

const testing = ref(false)
// The last test outcome, shown inline. Invariant: a shown result always describes
// the CURRENTLY-SAVED config — any form edit or plain save clears it (the composable
// owns the dirty-watching; see useInboxTestResult).
const { testCount, testError, clear: clearTestResult, setCount, setError, mutateSilently } =
  useInboxTestResult(form)

// The password field is emptied after a save, which keeps the stored one.
const clearSavedPassword = () =>
  mutateSilently(() => {
    form.password = ''
  })

const saveAndTestDisabled = computed(() =>
  !loaded.value || isSaveAndTestDisabled({ saving: saving.value, testing: testing.value, enabled: form.enabled }),
)

// Plain "Save" (no test) — always available so a disabled inbox can still be
// persisted. A previous test result no longer describes the newly-saved config,
// so it is cleared even if the form watcher already did.
async function onSave() {
  clearTestResult()
  try {
    await saveAsync()
    await clearSavedPassword()
    toast.add({ severity: 'success', summary: t('ui.inbox.saved'), life: 2000 })
  } catch (error) {
    saveFailed(t('ui.inbox.failed_save'), error)
  }
}

// test_inbox tests the SAVED config, so we SAVE first, then TEST (save-then-test).
// A save failure means the test never ran and is labeled as a SAVE error, not a
// failed connection test (SaveThenTestError.step distinguishes the two).
async function onSaveAndTest() {
  clearTestResult()
  testing.value = true
  try {
    const result = await runSaveThenTest(() => saveAsync(), () => testInbox())
    await clearSavedPassword()
    setCount(result.count)
    toast.add({ severity: 'success', summary: t('ui.inbox.saved'), life: 2000 })
  } catch (e) {
    const step = e instanceof SaveThenTestError ? e.step : 'test'
    setError(step)
    // The settings were stored before the test failed, the password among them.
    if (step === 'test' && isNewShell) await clearSavedPassword()
    saveFailed(
      step === 'save' ? t('ui.inbox.failed_save') : t('ui.inbox.test_failed'),
      e instanceof SaveThenTestError ? e.cause : e,
    )
  } finally {
    testing.value = false
  }
}

if (isNewShell) leaveGuard = useLeaveGuard({ values: () => ({ ...form }), running: () => saving.value || testing.value })
</script>

<template>
  <div class="inbox-settings">
    <h1 class="settings-title">{{ isRenamed ? t('ui.mail_import.title') : t('ui.inbox.title') }}</h1>
    <p class="section-hint">{{ t('ui.inbox.description') }}</p>

    <Card class="mb-4" style="max-width: 560px"><template #content>
      <div class="enable-toggle">
        <ToggleSwitch
          v-model="form.enabled"
          inputId="inbox-enabled"
          :ariaLabel="isRenamed ? t('ui.mail_import.title') : t('ui.inbox.title')"
          :disabled="isLoading"
        />
        <span v-if="isRenamed">{{ form.enabled ? t('ui.mail_import.enabled') : t('ui.mail_import.disabled') }}</span>
        <span v-else>{{ form.enabled ? t('ui.inbox.enabled') : t('ui.inbox.disabled') }}</span>
      </div>

      <template v-if="form.enabled">
        <div class="form-field">
          <label for="inbox-hostname">{{ t('ui.inbox.hostname') }}</label>
          <InputText id="inbox-hostname" v-model="form.hostname" class="w-full" />
        </div>

        <div class="form-field">
          <label for="inbox-port">{{ t('ui.inbox.port') }}</label>
          <InputNumber inputId="inbox-port" v-model="form.port" :useGrouping="false" class="w-full" :min="0" />
        </div>

        <div class="form-field">
          <div class="inline-toggle">
            <ToggleSwitch v-model="form.starttls" inputId="inbox-starttls" ariaLabelledby="inbox-starttls-label" />
            <span id="inbox-starttls-label">{{ t('ui.inbox.starttls') }}</span>
          </div>
        </div>

        <div class="form-field">
          <label for="inbox-username">{{ t('ui.inbox.username') }}</label>
          <InputText id="inbox-username" v-model="form.username" :autocomplete="'off'" class="w-full" />
        </div>

        <div class="form-field">
          <label for="inbox-password">{{ t('ui.inbox.password') }}</label>
          <Password inputId="inbox-password" v-model="form.password" :feedback="false" toggleMask :inputProps="{ autocomplete: 'new-password', name: 'inbox-password' }" :placeholder="t('ui.inbox.password_keep')" inputClass="w-full" class="w-full" />
          <small class="field-hint">{{ t('ui.inbox.password_keep') }}</small>
        </div>

        <div class="form-field">
          <label for="inbox-folder">{{ t('ui.inbox.folder') }}</label>
          <InputText id="inbox-folder" v-model="form.folder" class="w-full" />
          <small class="field-hint">{{ t('ui.inbox.folder_hint') }}</small>
        </div>

        <div class="form-field">
          <label for="inbox-tag">{{ t('ui.inbox.tag') }}</label>
          <InputText id="inbox-tag" v-model="form.tag" class="w-full" />
          <small class="field-hint">{{ t('ui.inbox.tag_hint') }}</small>
        </div>

        <div class="form-field">
          <div class="inline-toggle">
            <ToggleSwitch v-model="form.autoTagsEnabled" inputId="inbox-auto-tags" ariaLabelledby="inbox-auto-tags-label" />
            <span id="inbox-auto-tags-label">{{ t('ui.inbox.auto_tags') }}</span>
          </div>
          <small class="field-hint">{{ t('ui.inbox.auto_tags_hint') }}</small>
        </div>

        <div class="form-field">
          <div class="inline-toggle">
            <ToggleSwitch v-model="form.deleteImported" inputId="inbox-delete-imported" ariaLabelledby="inbox-delete-imported-label" />
            <span id="inbox-delete-imported-label">{{ t('ui.inbox.delete_imported') }}</span>
          </div>
          <small class="field-hint">{{ t('ui.inbox.delete_imported_hint') }}</small>
        </div>

        <div class="form-field">
          <div class="inline-toggle">
            <ToggleSwitch v-model="form.emlAttach" inputId="inbox-eml-attach" ariaLabelledby="inbox-eml-attach-label" />
            <span id="inbox-eml-attach-label">{{ t('ui.inbox.eml_attach') }}</span>
          </div>
          <small class="field-hint">{{ t('ui.inbox.eml_attach_hint') }}</small>
        </div>
      </template>

      <div class="actions">
        <!-- Saved before its settings are read, the form would send its defaults over them. -->
        <Button :label="t('save')" icon="pi pi-check" :loading="saving && !testing" :disabled="!loaded" @click="onSave" />
        <Button
          :label="t('ui.inbox.save_and_test')"
          icon="pi pi-play"
          severity="secondary"
          outlined
          :loading="testing"
          :disabled="saveAndTestDisabled"
          @click="onSaveAndTest"
        />
      </div>

      <Message v-if="testCount !== null" severity="success" class="test-result" :closable="false">
        {{ t('ui.inbox.test_success', { count: testCount }) }}
      </Message>
      <Message v-else-if="testError !== null" severity="error" class="test-result" :closable="false">
        {{ testError === 'save' ? t('ui.inbox.failed_save') : t('ui.inbox.test_failed') }}
      </Message>
    </template></Card>
  </div>
</template>

<style scoped>
.section-hint {
  margin: 0 0 1.25rem;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
  line-height: 1.5;
  max-width: 560px;
}
.enable-toggle {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.875rem;
  font-weight: 500;
  margin-bottom: 1.25rem;
}
.inline-toggle {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.875rem;
  font-weight: 500;
}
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
.field-hint {
  display: block;
  margin-top: 0.25rem;
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}
.w-full {
  width: 100%;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-top: 0.5rem;
}
.test-result {
  margin-top: 1rem;
}
</style>
