// The one list of places the signed-in app can navigate to. Every menu, hub and header button reads
// its icon, label, route and role from here, so the same destination cannot drift apart between two
// of them. It says nothing about placement: which destinations a surface shows, and how, is that
// surface's decision.
//
// i18n keys stay written out as string literals: the unused-key scan (scripts/check-i18n-parity.mjs)
// only recognises a key it can read in the source.

export type SettingsGroupKey = 'personal' | 'access' | 'content' | 'integrations' | 'system'

interface NavRecord {
  key: string
  /** Full PrimeIcons class. */
  icon: string
  labelKey: string
  /** The wording for a link that stands alone, where the bare title would not say what it does. */
  actionLabelKey?: string
  routeName: string
  /** Mirrors the route's own guard; the router stays the place that enforces it. */
  requiredRole: 'user' | 'admin'
}

interface MainDestination extends NavRecord {
  group: 'main'
  descKey?: string
}

export interface SettingsDestination extends NavRecord {
  group: SettingsGroupKey
  descKey: string
}

/** An entry of the settings that opens a dialog and therefore has no route. */
interface SettingsDialogEntry extends Omit<SettingsDestination, 'routeName'> {
  routeName?: undefined
}

export type SettingsEntry = SettingsDestination | SettingsDialogEntry

export type NavDestination = MainDestination | SettingsDestination

const RECORDS = [
  { key: 'documents', group: 'main', icon: 'pi pi-file', labelKey: 'ui.documents', routeName: 'documents', requiredRole: 'user' },
  { key: 'document-add', group: 'main', icon: 'pi pi-plus', labelKey: 'ui.add_document', routeName: 'document-add', requiredRole: 'user' },
  { key: 'tags', group: 'main', icon: 'pi pi-tags', labelKey: 'ui.tags_page.title', actionLabelKey: 'ui.manage_tags', routeName: 'tags', requiredRole: 'user' },
  { key: 'settings-hub', group: 'main', icon: 'pi pi-cog', labelKey: 'ui.nav.settings', routeName: 'settings-hub', requiredRole: 'user' },
  { key: 'history', group: 'main', icon: 'pi pi-history', labelKey: 'ui.history.title', routeName: 'history', requiredRole: 'user' },
  { key: 'document-trash', group: 'main', icon: 'pi pi-trash', labelKey: 'ui.trash', routeName: 'document-trash', requiredRole: 'user' },

  { key: 'account', group: 'personal', icon: 'pi pi-user', labelKey: 'ui.account.title', descKey: 'ui.settings.hub.desc.account', routeName: 'settings-account', requiredRole: 'user' },
  { key: 'api-keys', group: 'personal', icon: 'pi pi-key', labelKey: 'ui.apikeys.title', descKey: 'ui.settings.hub.desc.apikeys', routeName: 'settings-api-keys', requiredRole: 'user' },

  { key: 'users', group: 'access', icon: 'pi pi-users', labelKey: 'ui.users.title', descKey: 'ui.settings.hub.desc.users', routeName: 'settings-users', requiredRole: 'admin' },
  { key: 'groups', group: 'access', icon: 'pi pi-sitemap', labelKey: 'ui.groups.title', descKey: 'ui.settings.hub.desc.groups', routeName: 'settings-groups', requiredRole: 'admin' },
  { key: 'ldap', group: 'access', icon: 'pi pi-server', labelKey: 'ui.ldap.title', descKey: 'ui.settings.hub.desc.ldap', routeName: 'settings-ldap', requiredRole: 'admin' },
  { key: 'oidc', group: 'access', icon: 'pi pi-id-card', labelKey: 'ui.oidc.title', descKey: 'ui.settings.hub.desc.oidc', routeName: 'settings-oidc', requiredRole: 'admin' },

  { key: 'metadata', group: 'content', icon: 'pi pi-tags', labelKey: 'ui.metadata.title', descKey: 'ui.settings.hub.desc.metadata', routeName: 'settings-metadata', requiredRole: 'admin' },
  { key: 'vocabulary', group: 'content', icon: 'pi pi-list', labelKey: 'ui.vocabulary.title', descKey: 'ui.settings.hub.desc.vocabulary', routeName: 'settings-vocabulary', requiredRole: 'admin' },
  { key: 'tag-rules', group: 'content', icon: 'pi pi-bolt', labelKey: 'ui.tag_rules.title', descKey: 'ui.settings.hub.desc.tag_rules', routeName: 'settings-tag-rules', requiredRole: 'admin' },
  { key: 'workflow', group: 'content', icon: 'pi pi-sitemap', labelKey: 'ui.workflow_admin.title', descKey: 'ui.settings.hub.desc.workflow', routeName: 'settings-workflow', requiredRole: 'admin' },

  { key: 'config', group: 'system', icon: 'pi pi-cog', labelKey: 'ui.config.title', descKey: 'ui.settings.hub.desc.config', routeName: 'settings-config', requiredRole: 'admin' },
  { key: 'branding', group: 'system', icon: 'pi pi-palette', labelKey: 'ui.branding.title', descKey: 'ui.settings.hub.desc.branding', routeName: 'settings-branding', requiredRole: 'admin' },
  { key: 'inbox', group: 'system', icon: 'pi pi-inbox', labelKey: 'ui.inbox.title', descKey: 'ui.settings.hub.desc.inbox', routeName: 'settings-inbox', requiredRole: 'admin' },
  { key: 'webhooks', group: 'system', icon: 'pi pi-link', labelKey: 'ui.webhooks.title', descKey: 'ui.settings.hub.desc.webhooks', routeName: 'settings-webhooks', requiredRole: 'admin' },
  { key: 'stats', group: 'system', icon: 'pi pi-chart-bar', labelKey: 'ui.stats.title', descKey: 'ui.settings.hub.desc.stats', routeName: 'settings-stats', requiredRole: 'admin' },
  { key: 'monitoring', group: 'system', icon: 'pi pi-chart-line', labelKey: 'ui.monitoring.title', descKey: 'ui.settings.hub.desc.monitoring', routeName: 'settings-monitoring', requiredRole: 'admin' },
] as const satisfies readonly NavDestination[]

export type NavKey = (typeof RECORDS)[number]['key']

export const NAV_DESTINATIONS: readonly NavDestination[] = RECORDS

export function destination(key: NavKey): NavDestination {
  return NAV_DESTINATIONS.find((d) => d.key === key)!
}

const SETTINGS_GROUPS: ReadonlyArray<{ key: SettingsGroupKey; labelKey: string }> = [
  { key: 'personal', labelKey: 'ui.nav.personal' },
  { key: 'access', labelKey: 'ui.nav.group_access' },
  { key: 'content', labelKey: 'ui.nav.group_content' },
  { key: 'integrations', labelKey: 'ui.nav.group_integrations' },
  { key: 'system', labelKey: 'ui.nav.group_system' },
]

export interface SettingsSection<Entry extends SettingsEntry = SettingsDestination> {
  key: SettingsGroupKey
  labelKey: string
  destinations: Entry[]
}

const SETTINGS_DESTINATIONS = NAV_DESTINATIONS.filter((d): d is SettingsDestination => d.group !== 'main')

function sectionsOf<Entry extends SettingsEntry>(entries: readonly Entry[], isAdmin: boolean): SettingsSection<Entry>[] {
  return SETTINGS_GROUPS.map((group) => ({
    ...group,
    destinations: entries.filter((d) => d.group === group.key && (isAdmin || d.requiredRole === 'user')),
  })).filter((section) => section.destinations.length > 0)
}

/** The settings screens this user may open, under their section headings; empty sections are left out. */
export function settingsSections(isAdmin: boolean): SettingsSection[] {
  return sectionsOf(SETTINGS_DESTINATIONS, isAdmin)
}

// Where the new shell differs. Kept apart from the records, because the old shell stays as it is for as
// long as it exists.
const NEW_SHELL_CHANGES: Partial<Record<NavKey, Partial<Pick<SettingsDestination, 'group' | 'icon' | 'labelKey'>>>> = {
  metadata: { icon: 'pi pi-table' },
  workflow: { icon: 'pi pi-directions' },
  config: { icon: 'pi pi-sliders-h' },
  inbox: { group: 'integrations', labelKey: 'ui.mail_import.title' },
  webhooks: { group: 'integrations' },
}

const NEW_SHELL_SETTINGS: readonly SettingsEntry[] = [
  // Only here, and the first of its group: the fields a type asks for are defined under Custom metadata.
  { key: 'document-types', group: 'content', icon: 'pi pi-clone', labelKey: 'ui.document_types.title', descKey: 'ui.settings.hub.desc.document_types', routeName: 'settings-document-types', requiredRole: 'admin' },
  ...SETTINGS_DESTINATIONS.map((d) => ({ ...d, ...NEW_SHELL_CHANGES[d.key as NavKey] })),
  { key: 'about', group: 'system', icon: 'pi pi-info-circle', labelKey: 'ui.about.title', descKey: 'ui.settings.hub.desc.about', requiredRole: 'admin' },
]

/** The same for the new shell. An entry without a route opens the About dialog. */
export function newShellSettingsSections(isAdmin: boolean): SettingsSection<SettingsEntry>[] {
  return sectionsOf(NEW_SHELL_SETTINGS, isAdmin)
}
