import { describe, it, expect, beforeAll } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import router from '../router'
import en from '../locale/en.json'
import { NAV_DESTINATIONS, destination, settingsSections } from './navigation'

// The fixed list is written out here on purpose: adding, dropping or regrouping a destination has
// to be a deliberate edit in two places, never a side effect of touching the registry.
// [key, group, route name, required role, icon, label key, description key]
type Row = [string, string, string, string, string | undefined, string, string | undefined]
const EXPECTED: Row[] = [
  ['documents', 'main', 'documents', 'user', undefined, 'ui.documents', undefined],
  ['document-add', 'main', 'document-add', 'user', 'pi pi-plus', 'ui.add_document', undefined],
  ['tags', 'main', 'tags', 'user', 'pi pi-tags', 'ui.tags_page.title', undefined],
  ['settings-hub', 'main', 'settings-hub', 'user', 'pi pi-cog', 'ui.nav.settings', undefined],
  ['history', 'main', 'history', 'user', 'pi pi-history', 'ui.history.title', undefined],
  ['document-trash', 'main', 'document-trash', 'user', 'pi pi-trash', 'ui.trash', undefined],
  ['account', 'personal', 'settings-account', 'user', 'pi pi-user', 'ui.account.title', 'ui.settings.hub.desc.account'],
  ['api-keys', 'personal', 'settings-api-keys', 'user', 'pi pi-key', 'ui.apikeys.title', 'ui.settings.hub.desc.apikeys'],
  ['users', 'access', 'settings-users', 'admin', 'pi pi-users', 'ui.users.title', 'ui.settings.hub.desc.users'],
  ['groups', 'access', 'settings-groups', 'admin', 'pi pi-sitemap', 'ui.groups.title', 'ui.settings.hub.desc.groups'],
  ['ldap', 'access', 'settings-ldap', 'admin', 'pi pi-server', 'ui.ldap.title', 'ui.settings.hub.desc.ldap'],
  ['oidc', 'access', 'settings-oidc', 'admin', 'pi pi-id-card', 'ui.oidc.title', 'ui.settings.hub.desc.oidc'],
  ['metadata', 'content', 'settings-metadata', 'admin', 'pi pi-tags', 'ui.metadata.title', 'ui.settings.hub.desc.metadata'],
  ['vocabulary', 'content', 'settings-vocabulary', 'admin', 'pi pi-list', 'ui.vocabulary.title', 'ui.settings.hub.desc.vocabulary'],
  ['tag-rules', 'content', 'settings-tag-rules', 'admin', 'pi pi-bolt', 'ui.tag_rules.title', 'ui.settings.hub.desc.tag_rules'],
  ['workflow', 'content', 'settings-workflow', 'admin', 'pi pi-sitemap', 'ui.workflow_admin.title', 'ui.settings.hub.desc.workflow'],
  ['config', 'system', 'settings-config', 'admin', 'pi pi-cog', 'ui.config.title', 'ui.settings.hub.desc.config'],
  ['branding', 'system', 'settings-branding', 'admin', 'pi pi-palette', 'ui.branding.title', 'ui.settings.hub.desc.branding'],
  ['inbox', 'system', 'settings-inbox', 'admin', 'pi pi-inbox', 'ui.inbox.title', 'ui.settings.hub.desc.inbox'],
  ['webhooks', 'system', 'settings-webhooks', 'admin', 'pi pi-link', 'ui.webhooks.title', 'ui.settings.hub.desc.webhooks'],
  ['stats', 'system', 'settings-stats', 'admin', 'pi pi-chart-bar', 'ui.stats.title', 'ui.settings.hub.desc.stats'],
  ['monitoring', 'system', 'settings-monitoring', 'admin', 'pi pi-chart-line', 'ui.monitoring.title', 'ui.settings.hub.desc.monitoring'],
]

// Two destinations may share an icon only as one of these exact pairs; a third user of the same
// icon, or a different partner, is a new ambiguity and has to fail.
const SHARED_ICONS = [
  ['config', 'settings-hub'],
  ['groups', 'workflow'],
  ['metadata', 'tags'],
]

function englishText(key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en)
}

describe('navigation registry', () => {
  beforeAll(() => setActivePinia(createPinia()))

  it('holds exactly the fixed list of destinations, in order', () => {
    const rows = NAV_DESTINATIONS.map((d) => [
      d.key,
      d.group,
      d.routeName,
      d.requiredRole,
      d.icon,
      d.labelKey,
      d.descKey,
    ])
    expect(rows).toEqual(EXPECTED)
  })

  it.each(EXPECTED.map((row) => [row[0]]))('%s leads to an existing route that asks for the same role', (key) => {
    const entry = NAV_DESTINATIONS.find((d) => d.key === key)!
    const resolved = router.resolve({ name: entry.routeName })
    expect(resolved.name).toBe(entry.routeName)
    expect(resolved.matched.length).toBeGreaterThan(0)
    expect(entry.requiredRole === 'admin').toBe(resolved.meta.requiresAdmin ?? false)
  })

  it('covers every settings screen the router knows', () => {
    const routed = router
      .getRoutes()
      .map((r) => String(r.name ?? ''))
      .filter((name) => name.startsWith('settings-'))
    const registered = NAV_DESTINATIONS.map((d) => d.routeName).filter((name) => name.startsWith('settings-'))
    expect([...registered].sort()).toEqual(routed.sort())
  })

  it('shares an icon only between the three known pairs', () => {
    const byIcon = new Map<string, string[]>()
    for (const { key, icon } of NAV_DESTINATIONS) {
      if (icon) byIcon.set(icon, [...(byIcon.get(icon) ?? []), key])
    }
    const shared = [...byIcon.values()].filter((keys) => keys.length > 1).map((keys) => [...keys].sort())
    expect(shared.sort()).toEqual(SHARED_ICONS)
  })

  it('names only texts that exist', () => {
    for (const d of NAV_DESTINATIONS) {
      for (const key of [d.labelKey, d.descKey, d.actionLabelKey]) {
        if (key) expect(typeof englishText(key), key).toBe('string')
      }
    }
  })

  it('keeps the second wording of the tags link on the tags record', () => {
    expect(destination('tags').actionLabelKey).toBe('ui.manage_tags')
    expect(NAV_DESTINATIONS.filter((d) => d.actionLabelKey).map((d) => d.key)).toEqual(['tags'])
  })

  describe('settings sections', () => {
    const shape = (isAdmin: boolean) =>
      settingsSections(isAdmin).map((s) => [s.labelKey, s.destinations.map((d) => d.key)])

    it('gives a non-admin only the personal section, with no empty admin headings', () => {
      expect(shape(false)).toEqual([['ui.nav.personal', ['account', 'api-keys']]])
    })

    it('gives an admin the personal section and the three admin sections in order', () => {
      expect(shape(true)).toEqual([
        ['ui.nav.personal', ['account', 'api-keys']],
        ['ui.nav.group_access', ['users', 'groups', 'ldap', 'oidc']],
        ['ui.nav.group_content', ['metadata', 'vocabulary', 'tag-rules', 'workflow']],
        ['ui.nav.group_system', ['config', 'branding', 'inbox', 'webhooks', 'stats', 'monitoring']],
      ])
    })
  })
})
