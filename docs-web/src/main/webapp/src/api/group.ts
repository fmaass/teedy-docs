import api from './client'

export const ADMINISTRATORS_GROUP_ID = 'administrators'

export interface GroupListItem {
  // Stable across renames; the seeded administrators group is ADMINISTRATORS_GROUP_ID.
  id: string
  name: string
  parent: string | null
}

export interface GroupDetail {
  name: string
  parent?: string
  members: string[]
  // The members' account ids, in the order of members.
  member_ids?: string[]
}

// The ids of the group and the account the caller showed. The server refuses the change when the name now
// belongs to another group or account (renamed, or deleted and made again) instead of acting on that one.
// Both are required: a change the caller cannot tie to ids it showed is not sent at all.
export interface ExpectedTarget {
  groupId: string
  userId: string
}

export function listGroups() {
  return api.get<{ groups: GroupListItem[] }>('/group', { params: { sort_column: 1, asc: true } })
}

export function getGroup(name: string) {
  return api.get<GroupDetail>(`/group/${name}`)
}

export function createGroup(name: string, parent?: string) {
  const params = new URLSearchParams()
  params.set('name', name)
  if (parent) params.set('parent', parent)
  return api.put('/group', params)
}

export function updateGroup(currentName: string, name: string, parent?: string) {
  const params = new URLSearchParams()
  params.set('name', name)
  if (parent) params.set('parent', parent)
  return api.post(`/group/${currentName}`, params)
}

export function deleteGroup(name: string) {
  return api.delete(`/group/${name}`)
}

export function addGroupMember(name: string, username: string, expected: ExpectedTarget) {
  const params = new URLSearchParams()
  params.set('username', username)
  params.set('group_id', expected.groupId)
  params.set('user_id', expected.userId)
  return api.put(`/group/${name}`, params)
}

// By account id: a name such as "." or ".." would be dropped from the URL before the server sees it.
export function removeGroupMemberById(name: string, userId: string, groupId: string) {
  return api.delete(`/group/${name}/member/${encodeURIComponent(userId)}`, { params: { group_id: groupId } })
}
