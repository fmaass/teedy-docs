import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import en from '../../locale/en.json'
import type { UserListItem } from '../../api/user'
import { formatStorage, BYTES_PER_GB } from '../../utils/formatters'

// Mock the user api module. The flow under test is the disable/enable toggle:
// it must call updateUser(username, { disabled }) with the correct boolean, and
// it must reflect each user's `disabled` state from GET /user/list.
const apiMock = vi.hoisted(() => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
  disableUserTotp: vi.fn(),
}))
vi.mock('../../api/user', () => apiMock)

// The seeded administrators group, renamed here on purpose, beside another group that took its old name:
// the page must find it by its id.
const groupApiMock = vi.hoisted(() => ({
  ADMINISTRATORS_GROUP_ID: 'administrators',
  listGroups: vi.fn(),
  getGroup: vi.fn(),
  addGroupMember: vi.fn(),
  removeGroupMemberById: vi.fn(),
}))
vi.mock('../../api/group', () => groupApiMock)

const MEMBER_NAMES: Record<string, string> = { u5: 'carol' }

// Members of the seeded group by account id; the names beside them are what the server shows.
function seededGroup(memberIds: string[], groups = [
  { id: 'g-ops', name: 'ops', parent: 'Admins' },
  { id: 'g-decoy', name: 'administrators', parent: null },
  { id: 'administrators', name: 'Admins', parent: null },
]) {
  groupApiMock.listGroups.mockReset().mockResolvedValue({ data: { groups } })
  groupApiMock.getGroup.mockReset().mockImplementation((name: string) =>
    name === 'Admins'
      ? Promise.resolve({ data: { name: 'Admins', members: memberIds.map((id) => MEMBER_NAMES[id] ?? id), member_ids: memberIds } })
      : Promise.reject(new Error(`unexpected group ${name}`)))
  groupApiMock.addGroupMember.mockReset().mockResolvedValue({ data: { status: 'ok' } })
  groupApiMock.removeGroupMemberById.mockReset().mockResolvedValue({ data: { status: 'ok' } })
}
seededGroup([])

// Capture the confirmDanger options so the disable (danger-confirmed) path can be
// driven without a real overlay: invoking accept() simulates the user confirming.
const confirmDangerSpy = vi.hoisted(() => vi.fn())
vi.mock('../../composables/useConfirmDanger', () => ({
  useConfirmDanger: () => ({ confirmDanger: confirmDangerSpy }),
}))

// The toasts are the observable surface of a failed delete: what the admin is told when the
// backend refuses. Capture every toast.add so a test can assert the summary AND the detail.
const toastAdd = vi.hoisted(() => vi.fn())
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }))

// Reads the signed-in account's rights again; its own spec proves it takes a non-administrator off the page.
const recheckOwnRights = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('../../composables/useOwnRightsRecheck', () => ({ useOwnRightsRecheck: () => recheckOwnRights }))

beforeAll(() => {
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
})

import SettingsUsers from './SettingsUsers.vue'

const ENABLED_USER: UserListItem = {
  id: 'u1', username: 'alice', email: 'alice@x.com', totp_enabled: false,
  storage_quota: 1000, storage_current: 0, create_date: 1, admin: false, disabled: false,
}
const DISABLED_USER: UserListItem = {
  id: 'u2', username: 'bob', email: 'bob@x.com', totp_enabled: false,
  storage_quota: 1000, storage_current: 0, create_date: 1, admin: false, disabled: true,
}
const ADMIN_USER: UserListItem = {
  id: 'u3', username: 'root', email: 'root@x.com', totp_enabled: false,
  storage_quota: 1000, storage_current: 0, create_date: 1, admin: true, disabled: false,
}
const GUEST_USER: UserListItem = {
  id: 'guest', username: 'guest', email: 'guest@x.com', totp_enabled: false,
  storage_quota: 1000, storage_current: 0, create_date: 1, admin: false, disabled: false,
}

function mountView() {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return mount(SettingsUsers, {
    global: {
      plugins: [i18n, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
    },
  })
}

describe('SettingsUsers — disable/enable toggle', () => {
  beforeEach(() => {
    apiMock.listUsers.mockReset().mockResolvedValue({ data: { users: [ENABLED_USER, DISABLED_USER] } })
    apiMock.updateUser.mockReset().mockResolvedValue({ data: {} })
    confirmDangerSpy.mockReset()
  })

  it('reflects each user\'s disabled state from /user/list (badge shown only for disabled)', async () => {
    const wrapper = mountView()
    await flushPromises()
    const badges = wrapper.findAll('.badge-disabled')
    // Exactly one disabled user -> exactly one "Disabled" badge.
    expect(badges).toHaveLength(1)
    expect(badges[0].text()).toBe(en.disabled)
  })

  it('enabling a disabled user calls updateUser(username, { disabled: false }) with no danger confirm', async () => {
    const wrapper = mountView()
    await flushPromises()

    // Enable path is not destructive: it must NOT route through confirmDanger.
    ;(wrapper.vm as unknown as { toggleDisabled: (u: UserListItem) => void }).toggleDisabled(DISABLED_USER)
    await flushPromises()

    expect(confirmDangerSpy).not.toHaveBeenCalled()
    expect(apiMock.updateUser).toHaveBeenCalledTimes(1)
    expect(apiMock.updateUser).toHaveBeenCalledWith('bob', { disabled: false })
  })

  it('hides the disable/enable toggle for guest and admin rows, shows it for a normal row', async () => {
    apiMock.listUsers.mockReset().mockResolvedValue({
      data: { users: [ENABLED_USER, ADMIN_USER, GUEST_USER] },
    })
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as { canToggleDisabled: (u: UserListItem) => boolean }
    expect(vm.canToggleDisabled(ENABLED_USER)).toBe(true)
    expect(vm.canToggleDisabled(ADMIN_USER)).toBe(false)
    expect(vm.canToggleDisabled(GUEST_USER)).toBe(false)

    // DOM: exactly one row (the normal user) renders the disable-toggle button.
    const disableButtons = wrapper.findAll(
      `[aria-label="${en.ui.users.disable_user_btn}"], [aria-label="${en.ui.users.enable_user_btn}"]`,
    )
    expect(disableButtons).toHaveLength(1)
  })

  it('disabling an enabled user confirms first, then calls updateUser(username, { disabled: true })', async () => {
    const wrapper = mountView()
    await flushPromises()

    ;(wrapper.vm as unknown as { toggleDisabled: (u: UserListItem) => void }).toggleDisabled(ENABLED_USER)
    await flushPromises()

    // Disable is destructive-ish: it must confirm before mutating.
    expect(confirmDangerSpy).toHaveBeenCalledTimes(1)
    expect(apiMock.updateUser).not.toHaveBeenCalled()

    // Simulate the admin confirming the dialog.
    const opts = confirmDangerSpy.mock.calls[0][0] as { accept: () => void | Promise<void> }
    await opts.accept()
    await flushPromises()

    expect(apiMock.updateUser).toHaveBeenCalledTimes(1)
    expect(apiMock.updateUser).toHaveBeenCalledWith('alice', { disabled: true })
  })
})

describe('SettingsUsers — delete with document reassignment (#55)', () => {
  beforeEach(() => {
    apiMock.listUsers.mockReset().mockResolvedValue({ data: { users: [ENABLED_USER, DISABLED_USER] } })
    apiMock.deleteUser.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    confirmDangerSpy.mockReset()
  })

  it('deleting no longer routes through the plain danger-confirm (a reassign target is required)', async () => {
    const wrapper = mountView()
    await flushPromises()

    ;(wrapper.vm as unknown as { openDeleteDialog: (u: UserListItem) => void }).openDeleteDialog(ENABLED_USER)
    await flushPromises()

    // The delete flow opens the reassignment dialog, it does NOT fire the old confirmDanger.
    expect(confirmDangerSpy).not.toHaveBeenCalled()
    const vm = wrapper.vm as unknown as { showDeleteDialog: boolean; reassignToUsername: string | null }
    expect(vm.showDeleteDialog).toBe(true)
    expect(vm.reassignToUsername).toBeNull()
  })

  it('offers every active user except the one being deleted as a reassignment target', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openDeleteDialog: (u: UserListItem) => void
      reassignCandidates: UserListItem[]
    }
    vm.openDeleteDialog(ENABLED_USER)
    await flushPromises()

    const candidateNames = vm.reassignCandidates.map((u) => u.username)
    expect(candidateNames).not.toContain(ENABLED_USER.username)
    expect(candidateNames).toContain(DISABLED_USER.username)
  })

  it('deletes with the chosen target: calls deleteUser(username, reassignToUsername)', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openDeleteDialog: (u: UserListItem) => void
      reassignToUsername: string | null
      handleDelete: () => Promise<void>
      showDeleteDialog: boolean
    }
    vm.openDeleteDialog(ENABLED_USER)
    vm.reassignToUsername = 'bob'
    await vm.handleDelete()
    await flushPromises()

    expect(apiMock.deleteUser).toHaveBeenCalledTimes(1)
    expect(apiMock.deleteUser).toHaveBeenCalledWith('alice', 'bob')
    expect(vm.showDeleteDialog).toBe(false)
  })

  it('does NOT call deleteUser when no reassignment target is chosen', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openDeleteDialog: (u: UserListItem) => void
      handleDelete: () => Promise<void>
    }
    vm.openDeleteDialog(ENABLED_USER)
    // reassignToUsername left null.
    await vm.handleDelete()
    await flushPromises()

    expect(apiMock.deleteUser).not.toHaveBeenCalled()
  })
})

// #180: the reassignment prompt is shown only when the server says this account still owns documents
// or tags (`requires_reassign`). The fixtures above deliberately omit the flag, which must keep the
// old, safe behaviour (prompt shown) — those cases are covered by the block above.
describe('SettingsUsers — delete without reassignment (#180)', () => {
  const EMPTY_USER: UserListItem = { ...ENABLED_USER, requires_reassign: false }
  const OWNER_USER: UserListItem = { ...DISABLED_USER, requires_reassign: true }

  type DeleteVm = {
    openDeleteDialog: (u: UserListItem) => void
    handleDelete: () => Promise<void>
    deleteNeedsReassign: boolean
    reassignToUsername: string | null
    showDeleteDialog: boolean
  }

  beforeEach(() => {
    apiMock.listUsers.mockReset().mockResolvedValue({ data: { users: [EMPTY_USER, OWNER_USER] } })
    apiMock.deleteUser.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    confirmDangerSpy.mockReset()
  })

  it('deletes a user that owns nothing with no reassignment target at all', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as DeleteVm
    vm.openDeleteDialog(EMPTY_USER)
    await flushPromises()
    expect(vm.deleteNeedsReassign).toBe(false)

    await vm.handleDelete()
    await flushPromises()

    // No target argument: the API call must omit reassign_to_username entirely.
    expect(apiMock.deleteUser).toHaveBeenCalledTimes(1)
    expect(apiMock.deleteUser).toHaveBeenCalledWith('alice', undefined)
    expect(vm.showDeleteDialog).toBe(false)
  })

  it('still requires a target for a user flagged as owning content', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as DeleteVm
    vm.openDeleteDialog(OWNER_USER)
    await flushPromises()
    expect(vm.deleteNeedsReassign).toBe(true)

    await vm.handleDelete()
    await flushPromises()

    expect(apiMock.deleteUser).not.toHaveBeenCalled()
  })

  it('renders the reassignment select only for a user that owns content', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as DeleteVm
    vm.openDeleteDialog(EMPTY_USER)
    await flushPromises()
    expect(document.querySelector('#reassign-target')).toBeNull()

    vm.showDeleteDialog = false
    await flushPromises()
    vm.openDeleteDialog(OWNER_USER)
    await flushPromises()
    expect(document.querySelector('#reassign-target')).not.toBeNull()
  })

  it('re-reads the user list when the delete dialog opens', async () => {
    const wrapper = mountView()
    await flushPromises()
    expect(apiMock.listUsers).toHaveBeenCalledTimes(1)

    ;(wrapper.vm as unknown as DeleteVm).openDeleteDialog(EMPTY_USER)
    await flushPromises()

    expect(apiMock.listUsers).toHaveBeenCalledTimes(2)
  })

  it('shows the reassignment prompt when the flag changed since the list was cached', async () => {
    // The list was cached while the account still owned nothing; by the time the admin opens the
    // delete dialog it owns a document. The re-read on open must flip the dialog to the prompt —
    // otherwise a destructive dialog is shaped by arbitrarily old data.
    apiMock.listUsers
      .mockReset()
      .mockResolvedValueOnce({ data: { users: [EMPTY_USER, OWNER_USER] } })
      .mockResolvedValue({ data: { users: [{ ...EMPTY_USER, requires_reassign: true }, OWNER_USER] } })
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as DeleteVm
    vm.openDeleteDialog(EMPTY_USER)
    await flushPromises()

    expect(vm.deleteNeedsReassign).toBe(true)
    expect(document.querySelector('#reassign-target')).not.toBeNull()
  })

  it('re-prompts for a target when the server refuses with ReassignRequired (race)', async () => {
    // The account acquired a document between the list fetch and the delete: the delete is refused
    // with the typed error, and the dialog must switch to the reassignment prompt rather than close.
    apiMock.deleteUser.mockReset().mockRejectedValue({ response: { data: { type: 'ReassignRequired' } } })
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as DeleteVm
    vm.openDeleteDialog(EMPTY_USER)
    await flushPromises()
    await vm.handleDelete()
    await flushPromises()

    expect(apiMock.deleteUser).toHaveBeenCalledWith('alice', undefined)
    expect(vm.showDeleteDialog).toBe(true)
    expect(vm.deleteNeedsReassign).toBe(true)

    // With a target chosen, the retry sends it.
    apiMock.deleteUser.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    vm.reassignToUsername = 'bob'
    await vm.handleDelete()
    await flushPromises()

    expect(apiMock.deleteUser).toHaveBeenCalledWith('alice', 'bob')
    expect(vm.showDeleteDialog).toBe(false)
  })
})

describe('SettingsUsers — storage quota field', () => {
  beforeEach(() => {
    apiMock.listUsers.mockReset().mockResolvedValue({ data: { users: [ENABLED_USER] } })
    apiMock.createUser.mockReset().mockResolvedValue({ data: {} })
    apiMock.updateUser.mockReset().mockResolvedValue({ data: {} })
    confirmDangerSpy.mockReset()
  })

  it('the create dialog sends storage_quota (defaulting to ~1GB) on create', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openAddDialog: () => void
      addForm: { username: string; email: string; password: string; storage_quota: number }
      handleAdd: () => Promise<void>
    }
    vm.openAddDialog()
    // The create default is the current ~1GB hardcoded value, now surfaced as a field.
    expect(vm.addForm.storage_quota).toBe(1000000000)
    vm.addForm.username = 'carol'
    vm.addForm.email = 'carol@x.com'
    vm.addForm.password = 'Password1'
    vm.addForm.storage_quota = 2000000000
    await vm.handleAdd()
    await flushPromises()

    expect(apiMock.createUser).toHaveBeenCalledTimes(1)
    // createUser(username, password, email, storageQuota)
    expect(apiMock.createUser).toHaveBeenCalledWith('carol', 'Password1', 'carol@x.com', 2000000000)
  })

  it('the edit dialog pre-fills the current quota and sends it on save', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openEditDialog: (u: UserListItem) => void
      editForm: { email: string; password: string; storage_quota: number }
      handleEdit: () => Promise<void>
    }
    vm.openEditDialog(ENABLED_USER)
    // Pre-filled from the user's current storage_quota.
    expect(vm.editForm.storage_quota).toBe(ENABLED_USER.storage_quota)
    vm.editForm.storage_quota = 5000000000
    await vm.handleEdit()
    await flushPromises()

    expect(apiMock.updateUser).toHaveBeenCalledTimes(1)
    expect(apiMock.updateUser).toHaveBeenCalledWith('alice', {
      email: 'alice@x.com',
      storage_quota: 5000000000,
    })
  })

  // Issue #49: the quota field is entered in GB; the API contract stays bytes. The
  // GB<->bytes conversion happens only at the UI boundary, using the SAME binary GB
  // basis (1024^3) that formatStorage displays — so the entered value reads back
  // identically wherever it is shown.
  it('converts a GB entry to bytes on create (5 GB -> 5 * 1024^3 bytes)', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openAddDialog: () => void
      addForm: { username: string; email: string; password: string; storage_quota: number }
      addQuotaGb: number
      handleAdd: () => Promise<void>
    }
    vm.openAddDialog()
    // Default bytes surface as their binary-GB equivalent in the field.
    expect(vm.addQuotaGb).toBeCloseTo(1000000000 / BYTES_PER_GB, 6)
    vm.addForm.username = 'carol'
    vm.addForm.email = 'carol@x.com'
    vm.addForm.password = 'Password1'
    // Admin enters 5 GB; the API must receive the binary byte-equivalent.
    ;(vm as unknown as { addQuotaGb: number }).addQuotaGb = 5
    expect(vm.addForm.storage_quota).toBe(5 * BYTES_PER_GB)
    await vm.handleAdd()
    await flushPromises()

    expect(apiMock.createUser).toHaveBeenCalledWith('carol', 'Password1', 'carol@x.com', 5 * BYTES_PER_GB)
  })

  // The consistency guard: the bytes produced by entering N GB, when passed back
  // through formatStorage (the display path), must render as "N.0 GB". This locks the
  // input basis to the display basis so a decimal/binary mismatch cannot recur.
  it('entered GB reads back as the same GB via formatStorage (input/display consistency)', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openAddDialog: () => void
      addForm: { storage_quota: number }
      addQuotaGb: number
    }
    vm.openAddDialog()
    ;(vm as unknown as { addQuotaGb: number }).addQuotaGb = 5
    expect(formatStorage(vm.addForm.storage_quota)).toBe('5.0 GB')
  })

  it('shows the existing quota in GB when editing and preserves exact bytes on an untouched save', async () => {
    // A non-round byte value that has no exact GB representation: an untouched save
    // must NOT re-multiply it back through GB (which would drift the stored bytes).
    // 5 GB + 243 B displays as 5.00 GB but is not a whole number of GB.
    const oddBytes = 5 * BYTES_PER_GB + 243
    const ODD_USER: UserListItem = { ...ENABLED_USER, storage_quota: oddBytes }
    apiMock.listUsers.mockReset().mockResolvedValue({ data: { users: [ODD_USER] } })
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openEditDialog: (u: UserListItem) => void
      editForm: { email: string; password: string; storage_quota: number }
      editQuotaGb: number
      handleEdit: () => Promise<void>
    }
    vm.openEditDialog(ODD_USER)
    // Field shows the bytes converted to GB for display.
    expect(vm.editQuotaGb).toBeCloseTo(oddBytes / BYTES_PER_GB, 6)
    // InputNumber re-emits the rounded display value (5) without a real change;
    // the exact stored bytes must survive.
    ;(vm as unknown as { editQuotaGb: number }).editQuotaGb = 5
    expect(vm.editForm.storage_quota).toBe(oddBytes)
    await vm.handleEdit()
    await flushPromises()

    expect(apiMock.updateUser).toHaveBeenCalledWith('alice', {
      email: 'alice@x.com',
      storage_quota: oddBytes,
    })
  })

  it('converts a changed GB entry to bytes on edit (2.5 GB -> 2.5 * 1024^3 bytes)', async () => {
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openEditDialog: (u: UserListItem) => void
      editForm: { email: string; password: string; storage_quota: number }
      editQuotaGb: number
      handleEdit: () => Promise<void>
    }
    vm.openEditDialog(ENABLED_USER)
    ;(vm as unknown as { editQuotaGb: number }).editQuotaGb = 2.5
    expect(vm.editForm.storage_quota).toBe(2.5 * BYTES_PER_GB)
    await vm.handleEdit()
    await flushPromises()

    expect(apiMock.updateUser).toHaveBeenCalledWith('alice', {
      email: 'alice@x.com',
      storage_quota: 2.5 * BYTES_PER_GB,
    })
  })
})

// #325: the backend refuses to delete the guest user (UserResource.delete guards
// Constants.GUEST_USER_ID) and any ADMIN-role user — the same two rows for which the disable
// toggle is already hidden. Offering a Delete button there can only ever produce a refusal toast,
// and that toast used to be the generic "Failed to delete user" with the backend's reason thrown
// away. Both halves are covered here: the action is not offered, and when the backend does refuse
// for any other reason its own message reaches the admin.
describe('SettingsUsers — actions the backend will never honour (#325)', () => {
  beforeEach(() => {
    apiMock.listUsers.mockReset().mockResolvedValue({
      data: { users: [ENABLED_USER, ADMIN_USER, GUEST_USER] },
    })
    apiMock.deleteUser.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    confirmDangerSpy.mockReset()
    toastAdd.mockReset()
  })

  it('offers the delete action only on rows the backend can actually delete', async () => {
    const wrapper = mountView()
    await flushPromises()

    // DOM first — this is the affordance the admin actually sees: the delete control exists on the
    // regular row only, not on the guest or admin row.
    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(3)
    const deleteByUser = Object.fromEntries(
      rows.map((row) => [
        row.find('.user-name').text().split(/\s+/).filter(Boolean)[0],
        row.find(`[aria-label="${en.delete}"]`).exists(),
      ]),
    )
    expect(deleteByUser).toEqual({ alice: true, root: false, guest: false })

    const vm = wrapper.vm as unknown as { canDelete: (u: UserListItem) => boolean }
    expect(vm.canDelete(ENABLED_USER)).toBe(true)
    expect(vm.canDelete(ADMIN_USER)).toBe(false)
    expect(vm.canDelete(GUEST_USER)).toBe(false)
  })

  it('surfaces the backend message as the toast detail when a delete is refused', async () => {
    // A refusal that is NOT ReassignRequired: the backend says exactly why, and that reason must
    // reach the admin instead of being replaced by the generic summary alone.
    apiMock.deleteUser.mockReset().mockRejectedValue({
      response: { data: { type: 'ForbiddenError', message: 'The guest user cannot be deleted' } },
    })
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openDeleteDialog: (u: UserListItem) => void
      reassignToUsername: string | null
      handleDelete: () => Promise<void>
    }
    vm.openDeleteDialog(ENABLED_USER)
    await flushPromises()
    vm.reassignToUsername = 'root'
    await vm.handleDelete()
    await flushPromises()

    const errorToasts = toastAdd.mock.calls
      .map((call) => call[0] as { severity: string; summary: string; detail?: string })
      .filter((toastArg) => toastArg.severity === 'error')
    expect(errorToasts).toHaveLength(1)
    expect(errorToasts[0].summary).toBe(en.ui.users.failed_delete)
    expect(errorToasts[0].detail).toBe('The guest user cannot be deleted')
  })

  it('falls back to the summary alone when the refusal carries no message', async () => {
    // A network failure or a body without a message must not produce an empty detail line.
    apiMock.deleteUser.mockReset().mockRejectedValue(new Error('network down'))
    const wrapper = mountView()
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      openDeleteDialog: (u: UserListItem) => void
      reassignToUsername: string | null
      handleDelete: () => Promise<void>
    }
    vm.openDeleteDialog(ENABLED_USER)
    await flushPromises()
    vm.reassignToUsername = 'root'
    await vm.handleDelete()
    await flushPromises()

    const errorToasts = toastAdd.mock.calls
      .map((call) => call[0] as { severity: string; summary: string; detail?: string })
      .filter((toastArg) => toastArg.severity === 'error')
    expect(errorToasts).toHaveLength(1)
    expect(errorToasts[0].summary).toBe(en.ui.users.failed_delete)
    // The key must be PRESENT with an undefined value: a toast built without a `detail` key at
    // all (the pre-fix shape) satisfies a bare toBeUndefined() and would hide a broken wiring.
    expect(errorToasts[0]).toHaveProperty('detail', undefined)
  })
})

describe('SettingsUsers — why a create was refused (#342)', () => {
  // Verbatim from ValidationUtil.validatePasswordStrength: the backend's own wording is what the
  // admin must see, so the fixture is the real string rather than a paraphrase.
  const POLICY_MESSAGE =
    'Password must contain at least one uppercase letter, one lowercase letter, and one digit'

  beforeEach(() => {
    apiMock.listUsers.mockReset().mockResolvedValue({ data: { users: [ENABLED_USER] } })
    apiMock.createUser.mockReset()
    confirmDangerSpy.mockReset()
    toastAdd.mockReset()
  })

  async function submitCreate() {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as unknown as {
      openAddDialog: () => void
      addForm: { username: string; email: string; password: string; storage_quota: number }
      handleAdd: () => Promise<void>
    }
    vm.openAddDialog()
    vm.addForm.username = 'carol'
    vm.addForm.email = 'carol@x.com'
    vm.addForm.password = 'password'
    await vm.handleAdd()
    await flushPromises()
    return toastAdd.mock.calls
      .map((call) => call[0] as { severity: string; summary: string; detail?: string })
      .filter((toastArg) => toastArg.severity === 'error')
  }

  it('shows the password-policy reason the server gave', async () => {
    apiMock.createUser.mockRejectedValue({
      response: { status: 400, data: { type: 'ValidationError', message: POLICY_MESSAGE } },
    })
    const errorToasts = await submitCreate()
    expect(errorToasts).toHaveLength(1)
    expect(errorToasts[0].summary).toBe(en.ui.users.failed_create)
    expect(errorToasts[0].detail).toBe(POLICY_MESSAGE)
  })

  it('keeps the friendly duplicate-username message without appending the server text', async () => {
    apiMock.createUser.mockRejectedValue({
      response: { status: 400, data: { type: 'AlreadyExistingUsername', message: 'Login already used' } },
    })
    const errorToasts = await submitCreate()
    expect(errorToasts).toHaveLength(1)
    expect(errorToasts[0].summary).toBe(en.ui.users.username_taken)
    expect(errorToasts[0]).toHaveProperty('detail', undefined)
  })

  it('a message that merely mentions the duplicate-username type is still shown as a refusal reason', async () => {
    // The friendly path is chosen by the type discriminator, never by text found in the body.
    const message = 'AlreadyExistingUsername is not the problem here'
    apiMock.createUser.mockRejectedValue({
      response: { status: 400, data: { type: 'ValidationError', message } },
    })
    const errorToasts = await submitCreate()
    expect(errorToasts).toHaveLength(1)
    expect(errorToasts[0].summary).toBe(en.ui.users.failed_create)
    expect(errorToasts[0].detail).toBe(message)
  })

  it('falls back to the generic summary alone on a network failure', async () => {
    apiMock.createUser.mockRejectedValue(new Error('network down'))
    const errorToasts = await submitCreate()
    expect(errorToasts).toHaveLength(1)
    expect(errorToasts[0].summary).toBe(en.ui.users.failed_create)
    // Present-but-undefined: a toast with no `detail` key at all is the pre-fix shape.
    expect(errorToasts[0]).toHaveProperty('detail', undefined)
  })

  it('treats a blank server message as absent', async () => {
    apiMock.createUser.mockRejectedValue({
      response: { status: 400, data: { type: 'ValidationError', message: '   ' } },
    })
    const errorToasts = await submitCreate()
    expect(errorToasts).toHaveLength(1)
    expect(errorToasts[0].summary).toBe(en.ui.users.failed_create)
    expect(errorToasts[0]).toHaveProperty('detail', undefined)
  })

  it('states the password policy under the add dialog password field, and only there', async () => {
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as unknown as { openAddDialog: () => void }
    vm.openAddDialog()
    await flushPromises()

    const hint = document.body.querySelector('#add-user-pass-hint')
    expect(hint).not.toBeNull()
    expect(hint?.textContent?.trim()).toBe(en.ui.users.password_policy_hint)
    // The hint is announced with the field, not just painted next to it.
    const input = document.body.querySelector('#add-user-pass')
    expect(input?.getAttribute('aria-describedby')).toBe('add-user-pass-hint')
    expect(document.body.querySelectorAll('[id$="-pass-hint"]')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('SettingsUsers — who is an administrator, and the administrators group', () => {
  const GROUP_ADMIN: UserListItem = {
    ...ENABLED_USER, id: 'u5', username: 'carol', admin: false, admin_effective: true, admin_groups: ['Admins'],
  }
  const NESTED_ADMIN: UserListItem = {
    ...ENABLED_USER, id: 'u6', username: 'dave', admin: false, admin_effective: true, admin_groups: ['ops'],
  }
  const ROLE_ADMIN: UserListItem = { ...ADMIN_USER, admin_effective: true, admin_groups: [] }
  const PLAIN: UserListItem = { ...ENABLED_USER, admin_effective: false, admin_groups: [] }
  const GUEST: UserListItem = { ...GUEST_USER, admin_effective: false, admin_groups: [] }

  function row(wrapper: ReturnType<typeof mountView>, username: string) {
    const found = wrapper.findAll('tbody tr').find((r) => r.find('.user-name').text().startsWith(username))
    if (!found) throw new Error(`no row for ${username}`)
    return found
  }

  const grantLabel = en.ui.users.grant_admin_btn.replace('{group}', 'Admins')
  const revokeLabel = en.ui.users.revoke_admin_btn.replace('{group}', 'Admins')

  beforeEach(() => {
    apiMock.listUsers.mockReset().mockResolvedValue({ data: { users: [ROLE_ADMIN, GROUP_ADMIN, NESTED_ADMIN, PLAIN, GUEST] } })
    apiMock.updateUser.mockReset().mockResolvedValue({ data: {} })
    apiMock.deleteUser.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    seededGroup(['u5'])
    confirmDangerSpy.mockReset()
    toastAdd.mockReset()
  })

  it('says why each administrator is one: the own role, or which group', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(row(wrapper, 'root').find('.user-admin').text()).toBe(en.ui.users.admin_by_role)
    expect(row(wrapper, 'carol').find('.user-admin').text()).toBe(en.ui.users.admin_by_groups.replace('{groups}', 'Admins'))
    expect(row(wrapper, 'dave').find('.user-admin').text()).toBe(en.ui.users.admin_by_groups.replace('{groups}', 'ops'))
    expect(row(wrapper, 'alice').find('.user-admin').exists()).toBe(false)
    expect(row(wrapper, 'guest').find('.user-admin').exists()).toBe(false)
  })

  it('shows a guest that older data gave the administrator role as what it is once signed in: no administrator', async () => {
    apiMock.listUsers.mockResolvedValue({
      data: { users: [ROLE_ADMIN, { ...GUEST, admin: true, admin_effective: false, admin_groups: [] }] },
    })
    const wrapper = mountView()
    await flushPromises()

    expect(row(wrapper, 'guest').find('.user-admin').exists()).toBe(false)
    expect(row(wrapper, 'root').find('.user-admin').text()).toBe(en.ui.users.admin_by_role)
  })

  it('removes a direct member from the seeded group, found by its id under its new name, after a confirm', async () => {
    const wrapper = mountView()
    await flushPromises()

    await row(wrapper, 'carol').find(`[aria-label="${revokeLabel}"]`).trigger('click')
    expect(groupApiMock.removeGroupMemberById).not.toHaveBeenCalled()
    const opts = confirmDangerSpy.mock.calls[0][0] as { message: string; accept: () => Promise<void> }
    expect(opts.message).toContain('"carol"')
    expect(opts.message).toContain('Admins')
    await opts.accept()
    await flushPromises()

    // The account and the group the page showed, by id: a rename or a new account under the same name
    // since the page loaded is refused instead of acting on somebody else.
    expect(groupApiMock.removeGroupMemberById).toHaveBeenCalledWith('Admins', 'u5', 'administrators')
    expect(groupApiMock.addGroupMember).not.toHaveBeenCalled()
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'success', summary: en.ui.users.admin_revoked.replace('{group}', 'Admins'),
    }))
    // The list is read again, so the row shows what the server now says.
    expect(apiMock.listUsers.mock.calls.length).toBeGreaterThan(1)
  })

  it('offers an account made again under a member\'s name the grant, not the old account\'s revoke', async () => {
    // carol was deleted and made again: same name, new id, and the new account is in no group.
    apiMock.listUsers.mockResolvedValue({
      data: { users: [ROLE_ADMIN, { ...PLAIN, id: 'u7', username: 'carol' }, GUEST] },
    })
    const wrapper = mountView()
    await flushPromises()

    expect(row(wrapper, 'carol').find(`[aria-label="${revokeLabel}"]`).exists()).toBe(false)
    expect(row(wrapper, 'carol').find(`[aria-label="${grantLabel}"]`).exists()).toBe(true)
  })

  it('adds somebody who is not a direct member, also one who is an administrator through another group', async () => {
    const wrapper = mountView()
    await flushPromises()

    expect(row(wrapper, 'dave').find(`[aria-label="${revokeLabel}"]`).exists()).toBe(false)
    await row(wrapper, 'dave').find(`[aria-label="${grantLabel}"]`).trigger('click')
    const opts = confirmDangerSpy.mock.calls[0][0] as { accept: () => Promise<void> }
    await opts.accept()
    await flushPromises()

    expect(groupApiMock.addGroupMember).toHaveBeenCalledWith('Admins', 'dave', { groupId: 'administrators', userId: 'u6' })
  })

  it('never offers the guest account the administrators group', async () => {
    const wrapper = mountView()
    await flushPromises()

    const guestRow = row(wrapper, 'guest')
    expect(guestRow.find(`[aria-label="${grantLabel}"]`).exists()).toBe(false)
    expect(guestRow.find(`[aria-label="${revokeLabel}"]`).exists()).toBe(false)
    expect(row(wrapper, 'alice').find(`[aria-label="${grantLabel}"]`).exists()).toBe(true)
  })

  it('offers no membership change when the server names no group with the seeded id', async () => {
    seededGroup(['u5'], [{ id: 'g-ops', name: 'ops', parent: null }])
    const wrapper = mountView()
    await flushPromises()

    expect(wrapper.findAll(`[aria-label="${grantLabel}"], [aria-label="${revokeLabel}"]`)).toHaveLength(0)
    expect(groupApiMock.getGroup).not.toHaveBeenCalled()
  })

  it('tells the administrator why the server refused to remove the last administrator', async () => {
    groupApiMock.removeGroupMemberById.mockRejectedValue({
      response: { data: { type: 'LastAdministratorError', message: 'This change would leave no enabled administrator' } },
    })
    const wrapper = mountView()
    await flushPromises()

    await row(wrapper, 'carol').find(`[aria-label="${revokeLabel}"]`).trigger('click')
    await (confirmDangerSpy.mock.calls[0][0] as { accept: () => Promise<void> }).accept()
    await flushPromises()

    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'error', summary: en.ui.users.failed_admin_change, detail: en.ui.users.last_admin_refused,
    }))
  })

  it('tells the administrator why the server refused to make the guest one', async () => {
    groupApiMock.addGroupMember.mockRejectedValue({
      response: { data: { type: 'GuestAdministratorError', message: 'x' } },
    })
    const wrapper = mountView()
    await flushPromises()

    await row(wrapper, 'alice').find(`[aria-label="${grantLabel}"]`).trigger('click')
    await (confirmDangerSpy.mock.calls[0][0] as { accept: () => Promise<void> }).accept()
    await flushPromises()

    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'error', detail: en.ui.users.guest_admin_refused,
    }))
  })

  it('says the group or the account changed since the page loaded, and reads both lists again', async () => {
    groupApiMock.addGroupMember.mockRejectedValue({
      response: { data: { type: 'StaleTargetError', message: 'x' } },
    })
    const wrapper = mountView()
    await flushPromises()
    const usersReads = apiMock.listUsers.mock.calls.length
    const groupsReads = groupApiMock.listGroups.mock.calls.length

    await row(wrapper, 'alice').find(`[aria-label="${grantLabel}"]`).trigger('click')
    await (confirmDangerSpy.mock.calls[0][0] as { accept: () => Promise<void> }).accept()
    await flushPromises()

    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'error', detail: en.ui.users.stale_target_refused,
    }))
    expect(apiMock.listUsers.mock.calls.length).toBeGreaterThan(usersReads)
    expect(groupApiMock.listGroups.mock.calls.length).toBeGreaterThan(groupsReads)
  })

  it('after taking the right from herself, reads her rights again and claims nothing about anybody else', async () => {
    // Alice (signed in) and Bob are administrators through groups only.
    const ALICE: UserListItem = { ...GROUP_ADMIN, id: 'u5', username: 'alice_admin' }
    const BOB: UserListItem = { ...NESTED_ADMIN, id: 'u6', username: 'bob_admin' }
    MEMBER_NAMES.u5 = 'alice_admin'
    apiMock.listUsers.mockResolvedValue({ data: { users: [ALICE, BOB] } })
    recheckOwnRights.mockClear()
    const wrapper = mountView()
    await flushPromises()

    // She is no administrator any more, so the list comes back without the administrator-only fields.
    const strip = ({ admin_effective: _e, admin_groups: _g, ...rest }: UserListItem) => rest
    apiMock.listUsers.mockResolvedValue({ data: { users: [strip(ALICE), strip(BOB)] } })
    seededGroup([])
    await row(wrapper, 'alice_admin').find(`[aria-label="${revokeLabel}"]`).trigger('click')
    await (confirmDangerSpy.mock.calls[0][0] as { accept: () => Promise<void> }).accept()
    await flushPromises()

    expect(recheckOwnRights).toHaveBeenCalled()
    // Missing fields are unknown, not "no": Bob is not shown as somebody to make an administrator.
    expect(wrapper.text()).not.toContain(en.ui.users.administrator)
    expect(wrapper.find(`[aria-label="${grantLabel}"]`).exists()).toBe(false)
    expect(wrapper.find(`[aria-label="${revokeLabel}"]`).exists()).toBe(false)
    MEMBER_NAMES.u5 = 'carol'
  })

  it('says why disabling or deleting the last administrator was refused', async () => {
    const refusal = { response: { data: { type: 'LastAdministratorError', message: 'x' } } }
    apiMock.updateUser.mockRejectedValue(refusal)
    apiMock.deleteUser.mockRejectedValue(refusal)
    const wrapper = mountView()
    await flushPromises()
    const vm = wrapper.vm as unknown as {
      setDisabled: (u: UserListItem, d: boolean) => Promise<void>
      openDeleteDialog: (u: UserListItem) => void
      handleDelete: () => Promise<void>
    }

    await vm.setDisabled(GROUP_ADMIN, true)
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      summary: en.ui.users.failed_disable_user, detail: en.ui.users.last_admin_refused,
    }))

    apiMock.listUsers.mockResolvedValue({
      data: { users: [ROLE_ADMIN, { ...GROUP_ADMIN, requires_reassign: false }, NESTED_ADMIN, PLAIN, GUEST] },
    })
    vm.openDeleteDialog(GROUP_ADMIN)
    await flushPromises()
    await vm.handleDelete()
    await flushPromises()
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      summary: en.ui.users.failed_delete, detail: en.ui.users.last_admin_refused,
    }))
  })
})
