// Made-up data for the component gallery. Plain values without runtime imports, because the Vite
// configuration loads this file too, to answer the API calls (fixtureApi.ts).
import type { AclEntry, AclTarget } from '../../api/acl'
import type { DocumentDetail, DocumentListItem } from '../../api/document'
import type { Tag, TagIcon } from '../../api/tag'
import type { ThemeConfig } from '../../api/theme'
import type { UserInfo } from '../../api/user'

/** Part of every fixture id and of the page itself; a production build must not contain it. */
export const GALLERY_MARKER = 'teedy-gallery-only'

const id = (name: string) => `${GALLERY_MARKER}-${name}`
const DAY = Date.UTC(2026, 0, 15)

export const user: UserInfo = {
  anonymous: false,
  username: 'admin',
  email: 'admin@example.com',
  storage_current: 0,
  storage_quota: 1_000_000_000,
  groups: ['administrators'],
  is_default_password: true,
  base_functions: ['ADMIN'],
  onboarding: false,
}

export const theme: ThemeConfig = { name: 'Teedy', color: '#ffffff', css: '' }

export const tagIcons: TagIcon[] = [
  { id: id('icon-1'), name: 'Round', mimetype: 'image/svg+xml' },
  { id: id('icon-2'), name: 'Square', mimetype: 'image/svg+xml' },
]
export const missingId = id('missing')

// White text reaches 4.5:1 on every one of these colours.
export const insurance: Tag = {
  id: id('insurance'),
  name: 'Insurance',
  color: '#1d4ed8',
  icon: 'emoji:\u{1F3E0}',
  parent: null,
  synonyms: ['Versicherung', 'assurance', 'cover', 'policy', 'protection'],
}
export const car: Tag = { id: id('car'), name: 'Car', color: '#15803d', parent: insurance.id, synonyms: ['auto'] }
export const invoices: Tag = { id: id('invoices'), name: 'Invoices', color: '#b91c1c', parent: null, synonyms: [] }
export const taxes: Tag = { id: id('taxes'), name: 'Taxes 2026', color: '#7e22ce', parent: null, icon: `set:${tagIcons[0].id}` }
export const contracts: Tag = { id: id('contracts'), name: 'Contracts', color: '#9a3412', parent: null }
export const health: Tag = { id: id('health'), name: 'Health', color: '#0f766e', parent: null }
export const tags: Tag[] = [insurance, car, invoices, taxes, contracts, health]

export const tagCounts: Record<string, number> = {
  [insurance.id]: 4,
  [car.id]: 12,
  [invoices.id]: 31,
  [taxes.id]: 7,
  [contracts.id]: 0,
  [health.id]: 2,
}
export const subtreeCounts = { ...tagCounts, [insurance.id]: 15 }

function listItem(name: string, over: Partial<DocumentListItem>): DocumentListItem {
  return {
    id: id(name),
    title: name,
    description: null,
    create_date: DAY,
    update_date: DAY,
    language: 'eng',
    file_id: null,
    file_count: 0,
    tags: [],
    shared: false,
    ...over,
  }
}

export const documents: DocumentListItem[] = [
  listItem('policy', {
    title: 'Car insurance policy',
    file_id: id('file-policy'),
    file_count: 2,
    tags: tags.slice(0, 5),
    favorite: true,
  }),
  listItem('invoice', {
    title: 'Invoice for the kitchen renovation, including the second delivery and the returned items',
    file_count: 1,
    tags: [invoices],
    active_route: true,
    current_step_name: 'Approve the amount',
  }),
  listItem('note', { title: 'Note', language: 'deu' }),
]
/** The fixture API refuses to change this document's favourite state. */
export const refusedDocumentId = id('refused')

const file = (name: string, mimetype: string, size: number) => ({
  id: id(`file-${name.split('.')[0]}`),
  name,
  mimetype,
  size,
  version: 0,
  create_date: DAY,
  creator: 'admin',
})
export const files = [
  file('policy.pdf', 'application/pdf', 482_113),
  file('photo.png', 'image/png', 1_204_880),
  file('a-very-long-file-name-that-does-not-fit-into-its-column-2026.docx', 'application/msword', 20_480),
]

export const documentDetail: DocumentDetail = {
  ...documents[0],
  description: '<p>Valid until <strong>December 2026</strong>.</p>',
  subject: 'Insurance',
  identifier: null,
  publisher: null,
  format: null,
  source: null,
  type: null,
  coverage: null,
  rights: null,
  creator: 'admin',
  writable: true,
  file_id_cover: null,
  contributors: [],
  relations: [],
  metadata: [],
  files: files.slice(0, 2),
}

export const aclTargets: { users: AclTarget[]; groups: AclTarget[] } = {
  users: [{ id: id('user-anna'), name: 'anna', type: 'USER' }],
  groups: [{ id: id('group-family'), name: 'family', type: 'GROUP' }],
}
export const acls: AclEntry[] = [
  { perm: 'WRITE', id: id('user-admin'), name: 'admin', type: 'USER' },
  { perm: 'READ', id: id('group-family'), name: 'family', type: 'GROUP' },
]
