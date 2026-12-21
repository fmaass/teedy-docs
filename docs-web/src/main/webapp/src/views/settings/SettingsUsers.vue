<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { listUsers, createUser, updateUser, deleteUser, disableUserTotp, type UserListItem } from '../../api/user'
import { listGroups, getGroup, addGroupMember, removeGroupMemberById, ADMINISTRATORS_GROUP_ID } from '../../api/group'
import Button from 'primevue/button'
import InputText from 'primevue/inputtext'
import InputNumber from 'primevue/inputnumber'
import Password from 'primevue/password'
import Dialog from 'primevue/dialog'
import DataTable from 'primevue/datatable'
import Column from 'primevue/column'
import Select from 'primevue/select'
import Message from 'primevue/message'
import { useToast } from 'primevue/usetoast'
import { useConfirmDanger } from '../../composables/useConfirmDanger'
import { useOwnRightsRecheck } from '../../composables/useOwnRightsRecheck'
import { formatDate, formatStorage, BYTES_PER_GB } from '../../utils/formatters'
import { apiErrorMessage } from '../../utils/apiError'
import EmptyState from '../../components/EmptyState.vue'
import ErrorState from '../../components/ErrorState.vue'

const { t } = useI18n()
const toast = useToast()
const { confirmDanger } = useConfirmDanger()
const queryClient = useQueryClient()

const { data: usersData, isLoading: loading, isError, isFetching: usersFetching, refetch } = useQuery({
  queryKey: ['users'],
  queryFn: () => listUsers().then((r) => r.data.users),
})

const users = computed(() => usersData.value ?? [])
const recheckOwnRights = useOwnRightsRecheck()

// The server sends who is an administrator only to an administrator. Without those fields nothing is known
// about anybody's right, so the page shows nothing about it rather than "not an administrator".
const administratorFieldsKnown = computed(
  () => users.value.length > 0 && users.value.every((u) => u.admin_effective !== undefined),
)

// The seeded administrators group, found by its id because an administrator may have renamed it. The
// same query key and shape as the Groups page, so a change made there shows here too.
const { data: groupsData } = useQuery({
  queryKey: ['groups'],
  queryFn: () => listGroups().then((r) => r.data.groups),
})
const administratorsGroupName = computed(
  () => groupsData.value?.find((g) => g.id === ADMINISTRATORS_GROUP_ID)?.name ?? null,
)
// Who is DIRECTLY in that group: the only membership this page adds or removes. Somebody who is an
// administrator through another group keeps that, and the page says so.
const { data: administratorsGroupMembers } = useQuery({
  queryKey: ['groups', 'members', administratorsGroupName],
  // By account id: an account deleted and made again under a member's name is not a member.
  queryFn: () => getGroup(administratorsGroupName.value!).then((r) => r.data.member_ids ?? []),
  enabled: computed(() => administratorsGroupName.value !== null),
})

// The API stores/expects the storage quota in bytes; admins think in GB. These
// helpers convert only at the UI boundary — the form models stay in bytes so the
// API contract is unchanged. BYTES_PER_GB is the SAME binary basis formatStorage
// uses, so the value entered here reads back identically wherever it is displayed.
function bytesToGb(bytes: number): number {
  return bytes / BYTES_PER_GB
}

function gbToBytes(gb: number): number {
  return Math.round(gb * BYTES_PER_GB)
}

// Match the InputNumber's maxFractionDigits so the write-back guard compares the
// entered value against the SAME rounded GB the field displays.
const QUOTA_DISPLAY_DIGITS = 2

function roundGb(gb: number): number {
  return Number(gb.toFixed(QUOTA_DISPLAY_DIGITS))
}

// A writable GB view over a bytes ref. Reads bytes->GB; on write, if the entered GB
// equals the GB the field currently DISPLAYS (rounded), the exact stored bytes are
// kept — InputNumber re-emits its rounded display value on focus/blur even when the
// admin changed nothing, and re-multiplying that would drift a non-round byte count.
// Any genuinely different entry is converted to bytes.
function gbModel(get: () => number, set: (bytes: number) => void) {
  return computed<number>({
    get: () => bytesToGb(get()),
    set: (gb) => {
      const value = typeof gb === 'number' && !Number.isNaN(gb) ? gb : 0
      if (roundGb(bytesToGb(get())) === roundGb(value)) return
      set(gbToBytes(value))
    },
  })
}

// Add user dialog
const showAddDialog = ref(false)
const addForm = ref({ username: '', password: '', email: '', storage_quota: 1000000000 })
const addLoading = ref(false)
const addQuotaGb = gbModel(
  () => addForm.value.storage_quota,
  (bytes) => { addForm.value.storage_quota = bytes },
)

function openAddDialog() {
  addForm.value = { username: '', password: '', email: '', storage_quota: 1000000000 }
  showAddDialog.value = true
}

async function handleAdd() {
  if (!addForm.value.username || !addForm.value.password || !addForm.value.email) {
    toast.add({ severity: 'warn', summary: t('ui.users.all_fields_required'), life: 2000 })
    return
  }
  addLoading.value = true
  try {
    await createUser(addForm.value.username, addForm.value.password, addForm.value.email, addForm.value.storage_quota)
    queryClient.invalidateQueries({ queryKey: ['users'] })
    showAddDialog.value = false
    toast.add({ severity: 'success', summary: t('ui.users.user_created'), life: 2000 })
  } catch (error: unknown) {
    toast.add({ severity: 'error', ...getCreateUserErrorToast(error), life: 3000 })
  } finally {
    addLoading.value = false
  }
}

// Edit user dialog
const showEditDialog = ref(false)
const editTarget = ref<UserListItem | null>(null)
const editForm = ref({ email: '', password: '', storage_quota: 0 })
const editLoading = ref(false)
const editQuotaGb = gbModel(
  () => editForm.value.storage_quota,
  (bytes) => { editForm.value.storage_quota = bytes },
)

function openEditDialog(user: UserListItem) {
  editTarget.value = user
  // Pre-fill the quota from the user's current storage_quota so a save without a change
  // is a no-op on the stored value.
  editForm.value = { email: user.email, password: '', storage_quota: user.storage_quota }
  showEditDialog.value = true
}

async function handleEdit() {
  if (!editTarget.value) return
  editLoading.value = true
  try {
    const data: { email?: string; password?: string; storage_quota?: number } = {
      email: editForm.value.email,
      storage_quota: editForm.value.storage_quota,
    }
    if (editForm.value.password) data.password = editForm.value.password
    await updateUser(editTarget.value.username, data)
    queryClient.invalidateQueries({ queryKey: ['users'] })
    showEditDialog.value = false
    toast.add({ severity: 'success', summary: t('ui.users.user_updated'), life: 2000 })
  } catch {
    toast.add({ severity: 'error', summary: t('ui.users.failed_update'), life: 3000 })
  } finally {
    editLoading.value = false
  }
}

// Delete user dialog. Deleting a user reassigns their documents and tags to a target user (their
// content is preserved), so the admin picks a surviving, distinct, active user before the departing
// account is removed. #180: that prompt appears only when the account actually owns something —
// `requires_reassign` from /user/list — otherwise the dialog is a plain confirmation.
const showDeleteDialog = ref(false)
const deleteTarget = ref<UserListItem | null>(null)
const reassignToUsername = ref<string | null>(null)
const deleteLoading = ref(false)
// Set when the server refuses a target-less delete (the account gained a document or tag after the
// list was fetched). It forces the reassignment prompt for the rest of this dialog, independently of
// when the refreshed list arrives.
const reassignForcedByServer = ref(false)

// Candidate reassignment targets: every active user except the one being deleted (a user
// cannot be reassigned to itself, and the backend rejects it too).
const reassignCandidates = computed(() =>
  users.value.filter((u) => u.username !== deleteTarget.value?.username),
)

// Read the flag off the LIVE list row rather than the captured object, so a refetch while the dialog
// is open is reflected. An absent flag means "required" — the server is the authority and refuses a
// target-less delete it disagrees with.
const deleteNeedsReassign = computed(() => {
  if (reassignForcedByServer.value) return true
  const username = deleteTarget.value?.username
  if (!username) return true
  const live = users.value.find((u) => u.username === username) ?? deleteTarget.value
  return live?.requires_reassign !== false
})

function openDeleteDialog(user: UserListItem) {
  deleteTarget.value = user
  reassignToUsername.value = null
  reassignForcedByServer.value = false
  showDeleteDialog.value = true
  // The cached list decides the SHAPE of a destructive dialog, and it can be arbitrarily old: this
  // view is not remounted while the admin stays on it, so a user who acquired a document or tag in
  // the meantime would still show a plain confirm. Re-read the list on every open, and keep the
  // confirm button busy until it lands (below) so nothing can be acted on from the stale shape.
  void refetch()
}

async function handleDelete() {
  if (!deleteTarget.value) return
  const needsReassign = deleteNeedsReassign.value
  if (needsReassign && !reassignToUsername.value) {
    toast.add({ severity: 'warn', summary: t('ui.users.reassign_required'), life: 2500 })
    return
  }
  deleteLoading.value = true
  try {
    await deleteUser(deleteTarget.value.username, needsReassign ? reassignToUsername.value! : undefined)
    queryClient.invalidateQueries({ queryKey: ['users'] })
    showDeleteDialog.value = false
    toast.add({ severity: 'success', summary: t('ui.users.user_deleted'), life: 2000 })
  } catch (error: unknown) {
    if (getErrorType(error) === 'ReassignRequired') {
      // The account acquired a document or tag since the list was fetched. Keep the dialog open,
      // switch it to the reassignment prompt and refresh the list behind it.
      reassignForcedByServer.value = true
      queryClient.invalidateQueries({ queryKey: ['users'] })
      toast.add({ severity: 'error', summary: t('ui.users.reassign_required'), life: 3000 })
    } else {
      // Any other refusal carries the backend's own reason (`{ type, message }`) — for the guest and
      // admin guards, literally why the account cannot be deleted. Showing only the generic summary
      // left the admin with nothing to act on (#325), so the message rides along as the detail;
      // absent or blank, the summary stands alone.
      toast.add({
        severity: 'error',
        summary: t('ui.users.failed_delete'),
        detail: refusalDetail(error),
        life: 3000,
      })
    }
  } finally {
    deleteLoading.value = false
  }
}

// Disable or re-enable an account. Disabling is a soft, per-request block that
// preserves the user's documents (unlike delete); re-enabling resurrects old
// sessions and API keys, so it is not treated as a destructive action.
function toggleDisabled(user: UserListItem) {
  if (user.disabled) {
    void setDisabled(user, false)
    return
  }
  confirmDanger({
    message: t('ui.users.disable_user_message', { username: user.username }),
    header: t('ui.users.disable_user_title'),
    icon: 'pi pi-ban',
    accept: () => setDisabled(user, true),
  })
}

async function setDisabled(user: UserListItem, disabled: boolean) {
  try {
    await updateUser(user.username, { disabled })
    queryClient.invalidateQueries({ queryKey: ['users'] })
    toast.add({
      severity: 'success',
      summary: disabled ? t('ui.users.user_disabled') : t('ui.users.user_enabled'),
      life: 2000,
    })
  } catch (error: unknown) {
    toast.add({
      severity: 'error',
      summary: disabled ? t('ui.users.failed_disable_user') : t('ui.users.failed_enable_user'),
      detail: refusalDetail(error),
      life: 3000,
    })
  }
}

function isAdministratorsGroupMember(user: UserListItem): boolean {
  return administratorsGroupMembers.value?.includes(user.id) ?? false
}

// The server refuses to make the guest an administrator, so the page never offers it.
function canChangeAdministrator(user: UserListItem): boolean {
  return administratorFieldsKnown.value
    && administratorsGroupName.value !== null && administratorsGroupMembers.value !== undefined
    && user.username !== GUEST_USERNAME
}

function toggleAdministrator(user: UserListItem) {
  const group = administratorsGroupName.value
  if (!group) return
  const member = isAdministratorsGroupMember(user)
  confirmDanger({
    message: t(member ? 'ui.users.revoke_admin_message' : 'ui.users.grant_admin_message', { username: user.username, group }),
    header: t(member ? 'ui.users.revoke_admin_title' : 'ui.users.grant_admin_title'),
    icon: 'pi pi-key',
    accept: () => setAdministratorsGroupMember(user, group, !member),
  })
}

async function setAdministratorsGroupMember(user: UserListItem, group: string, member: boolean) {
  try {
    if (member) {
      await addGroupMember(group, user.username, { groupId: ADMINISTRATORS_GROUP_ID, userId: user.id })
    } else {
      await removeGroupMemberById(group, user.id, ADMINISTRATORS_GROUP_ID)
    }
    toast.add({
      severity: 'success',
      summary: t(member ? 'ui.users.admin_granted' : 'ui.users.admin_revoked', { group }),
      life: 2000,
    })
    // The person may have taken the right from themselves.
    if (!member) await recheckOwnRights()
  } catch (error: unknown) {
    toast.add({ severity: 'error', summary: t('ui.users.failed_admin_change'), detail: refusalDetail(error), life: 4000 })
  } finally {
    // Also after a refusal: the list may have been stale, and the server's answer is the truth.
    queryClient.invalidateQueries({ queryKey: ['users'] })
    queryClient.invalidateQueries({ queryKey: ['groups'] })
  }
}

// The two refusals that protect the administrator right, in the reader's language; any other one carries
// the server's own reason.
function refusalDetail(error: unknown): string | undefined {
  switch (getErrorType(error)) {
    case 'LastAdministratorError':
      return t('ui.users.last_admin_refused')
    case 'GuestAdministratorError':
      return t('ui.users.guest_admin_refused')
    case 'StaleTargetError':
      return t('ui.users.stale_target_refused')
    default:
      return apiErrorMessage(error)
  }
}

function confirmDisableTotp(user: UserListItem) {
  confirmDanger({
    message: t('ui.users.disable_totp_message'),
    header: t('ui.users.disable_totp_title'),
    icon: 'pi pi-shield',
    accept: async () => {
      try {
        await disableUserTotp(user.username)
        queryClient.invalidateQueries({ queryKey: ['users'] })
        toast.add({ severity: 'success', summary: t('ui.users.totp_disabled'), life: 2000 })
      } catch {
        toast.add({ severity: 'error', summary: t('ui.users.failed_disable_totp'), life: 3000 })
      }
    },
  })
}

function getErrorType(error: unknown): string | undefined {
  return (error as { response?: { data?: { type?: string } } })?.response?.data?.type
}

function getCreateUserErrorToast(error: unknown): { summary: string; detail: string | undefined } {
  if (getErrorType(error) === 'AlreadyExistingUsername') {
    return { summary: t('ui.users.username_taken'), detail: undefined }
  }
  // A refused password (ValidationError) used to surface as a bare "failed to create", leaving the
  // admin guessing which rule was broken (#342); the backend's reason rides along as the detail.
  return { summary: t('ui.users.failed_create'), detail: apiErrorMessage(error) }
}

function userRowClass(data: UserListItem): string {
  return data.disabled ? 'row-disabled' : ''
}

// The backend force-ignores disabling the guest user or any ADMIN user
// (UserResource.update). Hide the toggle for those rows so it never presents a
// false-success affordance (a toast with no state change).
const GUEST_USERNAME = 'guest'
function canToggleDisabled(data: UserListItem): boolean {
  return data.username !== GUEST_USERNAME && !data.admin
}

// The backend also REFUSES to delete those same two kinds of row — the guest user
// (UserResource.delete guards Constants.GUEST_USER_ID) and any ADMIN-role user. The rules are
// independent of the disable rule above, they simply cover the same rows today, so a delete button
// on them could only ever produce a refusal toast (#325). Hide it, as the disable toggle does.
function canDelete(data: UserListItem): boolean {
  return data.username !== GUEST_USERNAME && !data.admin
}

</script>

<template>
  <div class="users-settings">
    <div class="users-header">
      <h1 class="settings-title">{{ t('ui.users.title') }}</h1>
      <Button :label="t('ui.users.add_user')" icon="pi pi-plus" size="small" @click="openAddDialog" />
    </div>

    <p class="users-hint"><i class="pi pi-info-circle" aria-hidden="true" /> {{ t('ui.users.disable_hint') }}</p>

    <DataTable
      :value="users"
      :loading="loading"
      :rowClass="userRowClass"
      stripedRows
      class="users-table"
      size="small"
    >
      <Column :header="t('ui.users.username')">
        <template #body="{ data }">
          <span class="user-name">
            <i class="pi pi-user" aria-hidden="true" />
            {{ data.username }}
            <span v-if="data.disabled" class="badge-disabled">{{ t('disabled') }}</span>
            <span v-if="data.totp_enabled" class="badge-totp" v-tooltip="t('ui.users.totp_enabled')">2FA</span>
          </span>
        </template>
      </Column>
      <Column field="email" :header="t('ui.users.email')">
        <template #body="{ data }">
          <span class="user-email">{{ data.email }}</span>
        </template>
      </Column>
      <Column :header="t('ui.users.storage')">
        <template #body="{ data }">
          <span class="user-storage">
            {{ formatStorage(data.storage_current) }} / {{ formatStorage(data.storage_quota) }}
          </span>
        </template>
      </Column>
      <Column v-if="administratorFieldsKnown" :header="t('ui.users.administrator')">
        <template #body="{ data }">
          <span v-if="data.admin_effective" class="user-admin">
            <span v-if="data.admin">{{ t('ui.users.admin_by_role') }}</span>
            <span v-if="data.admin_groups?.length">{{ t('ui.users.admin_by_groups', { groups: data.admin_groups.join(', ') }) }}</span>
          </span>
        </template>
      </Column>
      <Column :header="t('ui.users.created')">
        <template #body="{ data }">
          <span class="user-date">{{ formatDate(data.create_date) }}</span>
        </template>
      </Column>
      <Column header="" style="width: 200px">
        <template #body="{ data }">
          <span class="user-actions">
            <Button v-if="data.totp_enabled" icon="pi pi-shield" text rounded size="small" severity="warn" @click="confirmDisableTotp(data)" v-tooltip="t('ui.users.disable_totp_btn')" :aria-label="t('ui.users.disable_totp_btn')" />
            <Button
              v-if="canToggleDisabled(data)"
              :icon="data.disabled ? 'pi pi-check-circle' : 'pi pi-ban'"
              text rounded size="small"
              :severity="data.disabled ? 'success' : 'warn'"
              @click="toggleDisabled(data)"
              v-tooltip="data.disabled ? t('ui.users.enable_user_btn') : t('ui.users.disable_user_btn')"
              :aria-label="data.disabled ? t('ui.users.enable_user_btn') : t('ui.users.disable_user_btn')"
            />
            <Button
              v-if="canChangeAdministrator(data)"
              :icon="isAdministratorsGroupMember(data) ? 'pi pi-user-minus' : 'pi pi-key'"
              text rounded size="small"
              :severity="isAdministratorsGroupMember(data) ? 'warn' : 'secondary'"
              @click="toggleAdministrator(data)"
              v-tooltip="isAdministratorsGroupMember(data) ? t('ui.users.revoke_admin_btn', { group: administratorsGroupName }) : t('ui.users.grant_admin_btn', { group: administratorsGroupName })"
              :aria-label="isAdministratorsGroupMember(data) ? t('ui.users.revoke_admin_btn', { group: administratorsGroupName }) : t('ui.users.grant_admin_btn', { group: administratorsGroupName })"
            />
            <Button icon="pi pi-pencil" text rounded size="small" severity="secondary" @click="openEditDialog(data)" v-tooltip="t('edit')" :aria-label="t('edit')" />
            <Button v-if="canDelete(data)" icon="pi pi-trash" text rounded size="small" severity="danger" @click="openDeleteDialog(data)" v-tooltip="t('delete')" :aria-label="t('delete')" />
          </span>
        </template>
      </Column>
      <template #empty>
        <ErrorState v-if="isError" @retry="refetch()" />
        <EmptyState v-else icon="pi pi-users" :message="t('ui.users.no_users')" />
      </template>
    </DataTable>

    <!-- Add user dialog -->
    <Dialog v-model:visible="showAddDialog" :header="t('ui.users.add_user')" :style="{ width: '400px' }" modal>
      <div class="dialog-form">
        <div class="form-field">
          <label for="add-user-name">{{ t('ui.users.username') }} *</label>
          <InputText id="add-user-name" v-model="addForm.username" class="w-full" autofocus />
        </div>
        <div class="form-field">
          <label for="add-user-email">{{ t('ui.users.email') }} *</label>
          <InputText id="add-user-email" v-model="addForm.email" type="email" class="w-full" />
        </div>
        <div class="form-field">
          <label for="add-user-pass">{{ t('ui.users.password') }} *</label>
          <Password v-model="addForm.password" inputId="add-user-pass" :feedback="false" toggleMask :inputProps="{ autocomplete: 'new-password', name: 'new-password', 'aria-describedby': 'add-user-pass-hint' }" inputClass="w-full" class="w-full" />
          <small id="add-user-pass-hint" class="field-hint">{{ t('ui.users.password_policy_hint') }}</small>
        </div>
        <div class="form-field">
          <label for="add-user-quota">{{ t('ui.users.storage_quota') }}</label>
          <InputNumber inputId="add-user-quota" v-model="addQuotaGb" :useGrouping="true" :minFractionDigits="0" :maxFractionDigits="2" :suffix="' ' + t('ui.users.storage_quota_unit')" class="w-full" :min="0" />
          <small class="field-hint">{{ t('ui.users.storage_quota_hint', { human: formatStorage(addForm.storage_quota) }) }}</small>
        </div>
      </div>
      <template #footer>
        <Button :label="t('cancel')" severity="secondary" text @click="showAddDialog = false" />
        <Button :label="t('create')" icon="pi pi-check" :loading="addLoading" @click="handleAdd" />
      </template>
    </Dialog>

    <!-- Edit user dialog -->
    <Dialog v-model:visible="showEditDialog" :header="t('ui.users.edit_user', { username: editTarget?.username })" :style="{ width: '400px' }" modal>
      <div class="dialog-form">
        <div class="form-field">
          <label for="edit-user-email">{{ t('ui.users.email') }}</label>
          <InputText id="edit-user-email" v-model="editForm.email" type="email" class="w-full" />
        </div>
        <div class="form-field">
          <label for="edit-user-pass">{{ t('ui.account.new_password') }} <span class="text-muted">({{ t('ui.users.new_password_hint') }})</span></label>
          <Password v-model="editForm.password" inputId="edit-user-pass" :feedback="false" toggleMask :inputProps="{ autocomplete: 'new-password', name: 'new-password' }" inputClass="w-full" class="w-full" />
        </div>
        <div class="form-field">
          <label for="edit-user-quota">{{ t('ui.users.storage_quota') }}</label>
          <InputNumber inputId="edit-user-quota" v-model="editQuotaGb" :useGrouping="true" :minFractionDigits="0" :maxFractionDigits="2" :suffix="' ' + t('ui.users.storage_quota_unit')" class="w-full" :min="0" />
          <small class="field-hint">{{ t('ui.users.storage_quota_hint', { human: formatStorage(editForm.storage_quota) }) }}</small>
        </div>
      </div>
      <template #footer>
        <Button :label="t('cancel')" severity="secondary" text @click="showEditDialog = false" />
        <Button :label="t('save')" icon="pi pi-check" :loading="editLoading" @click="handleEdit" />
      </template>
    </Dialog>

    <!-- Delete user dialog: the reassignment prompt appears only for a user that still owns content -->
    <Dialog v-model:visible="showDeleteDialog" :header="t('ui.users.delete_user')" :style="{ width: '440px' }" modal>
      <div class="dialog-form">
        <Message severity="warn" :closable="false" class="delete-warning">
          {{ deleteNeedsReassign
            ? t('ui.users.delete_reassign_intro', { username: deleteTarget?.username })
            : t('ui.users.delete_confirm', { username: deleteTarget?.username }) }}
        </Message>
        <div v-if="deleteNeedsReassign" class="form-field">
          <label for="reassign-target">{{ t('ui.users.reassign_to') }} *</label>
          <Select
            v-model="reassignToUsername"
            inputId="reassign-target"
            :options="reassignCandidates"
            optionLabel="username"
            optionValue="username"
            :placeholder="t('ui.users.reassign_placeholder')"
            class="w-full"
            filter
          />
          <small class="field-hint">{{ t('ui.users.reassign_hint') }}</small>
        </div>
      </div>
      <template #footer>
        <Button :label="t('cancel')" severity="secondary" text @click="showDeleteDialog = false" />
        <Button
          :label="t('delete')"
          icon="pi pi-trash"
          severity="danger"
          :loading="deleteLoading || usersFetching"
          :disabled="deleteNeedsReassign && !reassignToUsername"
          @click="handleDelete"
        />
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.field-hint {
  font-size: 0.75rem;
  color: var(--p-text-muted-color);
}

.users-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 1.25rem;
}
.users-header h1 {
  margin: 0;
}

.users-hint {
  display: flex;
  align-items: baseline;
  gap: 0.4rem;
  margin: 0 0 1rem;
  font-size: 0.8125rem;
  color: var(--p-text-muted-color);
}

.users-table {
  max-width: 100%;
}

:deep(.row-disabled) {
  opacity: 0.6;
}

.user-name {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  font-weight: 500;
}

.badge-disabled {
  font-size: 0.625rem;
  background: var(--teedy-danger-bg);
  color: var(--teedy-danger-text);
  padding: 0.1rem 0.375rem;
  border-radius: 999px;
  font-weight: 600;
  text-transform: uppercase;
}
.badge-totp {
  font-size: 0.625rem;
  background: var(--teedy-success-bg);
  color: var(--teedy-success-text);
  padding: 0.1rem 0.375rem;
  border-radius: 999px;
  font-weight: 600;
}

.user-email,
.user-storage,
.user-date {
  color: var(--p-text-muted-color);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.user-admin {
  display: flex;
  flex-direction: column;
  font-size: var(--teedy-font-size-sm);
}

.user-actions {
  display: flex;
  gap: 0.125rem;
  justify-content: flex-end;
}

.dialog-form {
  display: flex;
  flex-direction: column;
  gap: 0;
  padding-top: 0.5rem;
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

.delete-warning {
  margin-bottom: 1rem;
}

</style>
