import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import PrimeVue from 'primevue/config'
import ToastService from 'primevue/toastservice'
import ConfirmationService from 'primevue/confirmationservice'
import Tooltip from 'primevue/tooltip'
import en from '../../locale/en.json'
import type { UserListItem } from '../../api/user'
import type { GroupListItem } from '../../api/group'

// Groups and Users show the same facts: who is in which group, and so who is an administrator. An
// administrator moves between the two screens with the app's cache settings, where a list fetched less
// than 30 seconds ago is shown again without asking the server. A change on Groups must therefore mark
// what Users shows as outdated.

const userApi = vi.hoisted(() => ({
  listUsers: vi.fn(),
  createUser: vi.fn(),
  updateUser: vi.fn(),
  deleteUser: vi.fn(),
  disableUserTotp: vi.fn(),
}))
vi.mock('../../api/user', () => userApi)

const groupApi = vi.hoisted(() => ({
  ADMINISTRATORS_GROUP_ID: 'administrators',
  listGroups: vi.fn(),
  getGroup: vi.fn(),
  createGroup: vi.fn(),
  updateGroup: vi.fn(),
  deleteGroup: vi.fn(),
  addGroupMember: vi.fn(),
  removeGroupMemberById: vi.fn(),
}))
vi.mock('../../api/group', () => groupApi)

const confirmDanger = vi.hoisted(() => vi.fn())
vi.mock('../../composables/useConfirmDanger', () => ({ useConfirmDanger: () => ({ confirmDanger }) }))
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: vi.fn() }) }))
const recheckOwnRights = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('../../composables/useOwnRightsRecheck', () => ({ useOwnRightsRecheck: () => recheckOwnRights }))

beforeAll(() => {
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {},
        dispatchEvent: () => false,
      }),
    })
  }
})

import SettingsUsers from './SettingsUsers.vue'
import SettingsGroups from './SettingsGroups.vue'

const ADMINS: GroupListItem = { id: 'administrators', name: 'Admins', parent: null }
const OPS: GroupListItem = { id: 'g-ops', name: 'ops', parent: 'Admins' }

function alice(adminGroups: string[]): UserListItem {
  return {
    id: 'u1', username: 'alice', email: 'alice@x.com', totp_enabled: false, storage_quota: 1000,
    storage_current: 0, create_date: 1, admin: false, disabled: false, requires_reassign: false,
    admin_effective: adminGroups.length > 0, admin_groups: adminGroups,
  }
}

/** What the server says now. Each test changes it the way the Groups action it performs would. */
let server: { aliceGroups: string[]; adminsMembers: string[]; groups: GroupListItem[] }

let queryClient: QueryClient

function mountScreen(component: typeof SettingsUsers | typeof SettingsGroups) {
  const i18n = createI18n({ legacy: false, locale: 'en', fallbackLocale: 'en', messages: { en } })
  return mount(component, {
    global: {
      plugins: [i18n, PrimeVue, ToastService, ConfirmationService, [VueQueryPlugin, { queryClient }]],
      directives: { tooltip: Tooltip },
    },
  })
}

function aliceAdministratorText(wrapper: ReturnType<typeof mountScreen>): string | null {
  const row = wrapper.findAll('tbody tr').find((r) => r.find('.user-name').text().startsWith('alice'))
  if (!row) throw new Error('no row for alice')
  const cell = row.find('.user-admin')
  return cell.exists() ? cell.text() : null
}

function hasRevokeButton(wrapper: ReturnType<typeof mountScreen>): boolean {
  const label = en.ui.users.revoke_admin_btn.replace('{group}', 'Admins')
  return wrapper.find(`[aria-label="${label}"]`).exists()
}

async function visitUsers() {
  const users = mountScreen(SettingsUsers)
  await flushPromises()
  return users
}

describe('Groups and Users with the production cache settings', () => {
  beforeEach(() => {
    // The production settings (queryClient.ts): fresh for 30 seconds, no refetch on window focus.
    queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false } },
    })
    server = { aliceGroups: [], adminsMembers: [], groups: [OPS, ADMINS] }
    userApi.listUsers.mockReset().mockImplementation(() =>
      Promise.resolve({ data: { users: [alice(server.aliceGroups)] } }))
    groupApi.listGroups.mockReset().mockImplementation(() => Promise.resolve({ data: { groups: server.groups } }))
    groupApi.getGroup.mockReset().mockImplementation((name: string) =>
      Promise.resolve({ data: {
        name,
        members: name === 'Admins' ? server.adminsMembers : ['alice'],
        member_ids: name === 'Admins' ? server.adminsMembers.map(() => 'u1') : ['u1'],
      } }))
    for (const fn of [groupApi.createGroup, groupApi.updateGroup, groupApi.deleteGroup, groupApi.addGroupMember, groupApi.removeGroupMemberById]) {
      fn.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    }
    confirmDanger.mockReset()
  })

  it('a member added to the administrators group on Groups shows on Users', async () => {
    const before = await visitUsers()
    expect(aliceAdministratorText(before)).toBeNull()
    expect(hasRevokeButton(before)).toBe(false)
    before.unmount()

    const groups = mountScreen(SettingsGroups)
    await flushPromises()
    const vm = groups.vm as unknown as {
      openMembersDialog: (g: GroupListItem) => Promise<void>
      memberToAdd: string | null
      handleAddMember: () => Promise<void>
    }
    await vm.openMembersDialog(ADMINS)
    vm.memberToAdd = 'u1'
    server = { ...server, aliceGroups: ['Admins'], adminsMembers: ['alice'] }
    await vm.handleAddMember()
    await flushPromises()
    groups.unmount()

    const after = await visitUsers()
    expect(aliceAdministratorText(after)).toBe(en.ui.users.admin_by_groups.replace('{groups}', 'Admins'))
    expect(hasRevokeButton(after)).toBe(true)
  })

  it('a member removed on Groups no longer shows as an administrator on Users', async () => {
    server = { ...server, aliceGroups: ['Admins'], adminsMembers: ['alice'] }
    const before = await visitUsers()
    expect(hasRevokeButton(before)).toBe(true)
    before.unmount()

    const groups = mountScreen(SettingsGroups)
    await flushPromises()
    const vm = groups.vm as unknown as {
      openMembersDialog: (g: GroupListItem) => Promise<void>
      handleRemoveMember: (u: string) => Promise<void>
    }
    await vm.openMembersDialog(ADMINS)
    server = { ...server, aliceGroups: [], adminsMembers: [] }
    await vm.handleRemoveMember('alice')
    await flushPromises()
    groups.unmount()

    const after = await visitUsers()
    expect(aliceAdministratorText(after)).toBeNull()
    expect(hasRevokeButton(after)).toBe(false)
  })

  it('a group moved out of the administrators group on Groups changes what Users says', async () => {
    server = { ...server, aliceGroups: ['ops'] }
    const before = await visitUsers()
    expect(aliceAdministratorText(before)).toBe(en.ui.users.admin_by_groups.replace('{groups}', 'ops'))
    before.unmount()

    const groups = mountScreen(SettingsGroups)
    await flushPromises()
    const vm = groups.vm as unknown as {
      openEditDialog: (g: GroupListItem) => void
      editForm: { name: string; parent: string }
      handleEdit: () => Promise<void>
    }
    vm.openEditDialog(OPS)
    vm.editForm = { name: 'ops', parent: '' }
    server = { ...server, aliceGroups: [], groups: [{ ...OPS, parent: null }, ADMINS] }
    await vm.handleEdit()
    await flushPromises()
    groups.unmount()

    const after = await visitUsers()
    expect(aliceAdministratorText(after)).toBeNull()
  })

  it('a group deleted on Groups changes what Users says', async () => {
    server = { ...server, aliceGroups: ['ops'] }
    const before = await visitUsers()
    expect(aliceAdministratorText(before)).not.toBeNull()
    before.unmount()

    const groups = mountScreen(SettingsGroups)
    await flushPromises()
    ;(groups.vm as unknown as { confirmDelete: (g: GroupListItem) => void }).confirmDelete(OPS)
    server = { ...server, aliceGroups: [], groups: [ADMINS] }
    await (confirmDanger.mock.calls[0][0] as { accept: () => Promise<void> }).accept()
    await flushPromises()
    groups.unmount()

    const after = await visitUsers()
    expect(aliceAdministratorText(after)).toBeNull()
  })
})

describe('Groups names the group and the account it showed', () => {
  type GroupsVm = {
    openMembersDialog: (g: GroupListItem) => Promise<void>
    memberToAdd: string | null
    handleAddMember: () => Promise<void>
    handleRemoveMember: (u: string) => Promise<void>
  }

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: false } },
    })
    userApi.listUsers.mockReset().mockResolvedValue({ data: { users: [alice([])] } })
    groupApi.listGroups.mockReset().mockResolvedValue({ data: { groups: [OPS, ADMINS] } })
    // A name that a path would read as "this directory": the removal must not put it in the URL.
    groupApi.getGroup.mockReset().mockResolvedValue({ data: { name: 'ops', members: ['.'], member_ids: ['u9'] } })
    groupApi.addGroupMember.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    groupApi.removeGroupMemberById.mockReset().mockResolvedValue({ data: { status: 'ok' } })
  })

  async function openOps() {
    const groups = mountScreen(SettingsGroups)
    await flushPromises()
    const vm = groups.vm as unknown as GroupsVm
    await vm.openMembersDialog(OPS)
    await flushPromises()
    return vm
  }

  it('removes a member by its account id, with the id of the group', async () => {
    const vm = await openOps()
    await vm.handleRemoveMember('.')
    await flushPromises()

    expect(groupApi.removeGroupMemberById).toHaveBeenCalledWith('ops', 'u9', 'g-ops')
  })

  it('adds a member with the ids of the group and the account', async () => {
    const vm = await openOps()
    vm.memberToAdd = 'u1'
    await vm.handleAddMember()
    await flushPromises()

    expect(groupApi.addGroupMember).toHaveBeenCalledWith('ops', 'alice', { groupId: 'g-ops', userId: 'u1' })
  })

  it('reads the signed-in account\'s rights again after a removal, a move or a deletion', async () => {
    const groups = mountScreen(SettingsGroups)
    await flushPromises()
    const vm = groups.vm as unknown as GroupsVm & {
      openEditDialog: (g: GroupListItem) => void
      editForm: { name: string; parent: string }
      handleEdit: () => Promise<void>
      confirmDelete: (g: GroupListItem) => void
    }
    groupApi.updateGroup.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    groupApi.deleteGroup.mockReset().mockResolvedValue({ data: { status: 'ok' } })
    confirmDanger.mockReset()

    recheckOwnRights.mockClear()
    await vm.openMembersDialog(OPS)
    await vm.handleRemoveMember('.')
    await flushPromises()
    expect(recheckOwnRights).toHaveBeenCalledTimes(1)

    vm.openEditDialog(OPS)
    vm.editForm = { name: 'ops', parent: '' }
    await vm.handleEdit()
    await flushPromises()
    expect(recheckOwnRights).toHaveBeenCalledTimes(2)

    vm.confirmDelete(OPS)
    await (confirmDanger.mock.calls[0][0] as { accept: () => Promise<void> }).accept()
    await flushPromises()
    expect(recheckOwnRights).toHaveBeenCalledTimes(3)
  })

  it('drops a chosen account that is gone once the list is read again, and adds nobody', async () => {
    const vm = await openOps()
    vm.memberToAdd = 'u1'
    // alice is deleted and made again under her name: a new account with a new id.
    userApi.listUsers.mockResolvedValue({ data: { users: [{ ...alice([]), id: 'u2' }] } })
    await queryClient.invalidateQueries({ queryKey: ['users'] })
    await flushPromises()

    expect(vm.memberToAdd).toBeNull()
    await vm.handleAddMember()
    await flushPromises()
    expect(groupApi.addGroupMember).not.toHaveBeenCalled()
  })

  it('reads the groups and the members again when the server says they changed', async () => {
    groupApi.removeGroupMemberById.mockRejectedValue({ response: { data: { type: 'StaleTargetError', message: 'x' } } })
    const vm = await openOps()
    const groupsReads = groupApi.listGroups.mock.calls.length
    const memberReads = groupApi.getGroup.mock.calls.length

    await vm.handleRemoveMember('.')
    await flushPromises()

    expect(groupApi.listGroups.mock.calls.length).toBeGreaterThan(groupsReads)
    expect(groupApi.getGroup.mock.calls.length).toBeGreaterThan(memberReads)
  })
})
