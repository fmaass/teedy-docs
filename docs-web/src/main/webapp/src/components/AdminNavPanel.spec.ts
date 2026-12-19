import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '../locale/en.json'

import AdminNavPanel from './AdminNavPanel.vue'

// Unit under test: the settings admin nav (#61) renders the admin items grouped
// into THREE labelled sections (Access & Users / Content Model / System) with the
// correct membership, plus the renamed personal header ("Personal"). ROUTES are
// unchanged — this asserts the presentation regroup only. (The running app version
// label moved to AppLayout's panel footer in #62; see e2e settings coverage.)

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })

function mountPanel(isAdmin = true, mode: 'settings' | 'tag' = 'settings') {
  return mount(AdminNavPanel, {
    props: {
      mode,
      isAdmin,
      currentRouteName: 'settings-account',
    },
    global: {
      plugins: [i18n],
      stubs: {
        'router-link': { template: '<a :data-route="to.name"><slot /></a>', props: ['to'] },
      },
    },
  })
}

describe('AdminNavPanel — settings nav regroup (#61)', () => {
  it('renames the personal section header to "Personal"', () => {
    const sections = mountPanel().findAll('.admin-nav-section').map((s) => s.text())
    expect(sections).toContain('Personal')
    expect(sections).not.toContain('Settings')
  })

  it('renders exactly the three admin group headers in order', () => {
    const sections = mountPanel().findAll('.admin-nav-section').map((s) => s.text())
    // Personal + the three admin groups, in render order.
    expect(sections).toEqual([
      'Personal',
      'Access & Users',
      'Content Model',
      'System',
    ])
  })

  it('places each admin item under its correct group section', () => {
    const wrapper = mountPanel()
    // Walk the flat DOM order: section header, then its links until the next header.
    const nodes = wrapper.findAll('.admin-nav-section, .admin-nav-link')
    const grouped: Record<string, string[]> = {}
    let current = ''
    for (const n of nodes) {
      if (n.classes().includes('admin-nav-section')) {
        current = n.text()
        grouped[current] = []
      } else {
        grouped[current].push(n.text())
      }
    }
    const { ui } = en
    expect(grouped['Access & Users']).toEqual([ui.users.title, ui.groups.title, ui.ldap.title, ui.oidc.title])
    expect(grouped['Content Model']).toEqual([
      ui.metadata.title,
      ui.vocabulary.title,
      ui.tag_rules.title,
      ui.workflow_admin.title,
    ])
    expect(grouped['System']).toEqual([
      ui.config.title,
      ui.branding.title,
      ui.inbox.title,
      ui.webhooks.title,
      ui.stats.title,
      ui.monitoring.title,
    ])
  })

  it('renders no admin group sections for a non-admin', () => {
    const sections = mountPanel(false).findAll('.admin-nav-section').map((s) => s.text())
    expect(sections).toEqual(['Personal'])
  })

  it('in tag mode shows the tags link alone under its own heading', () => {
    const wrapper = mountPanel(true, 'tag')
    expect(wrapper.findAll('.admin-nav-section').map((s) => s.text())).toEqual([en.ui.tags_page.title])
    expect(wrapper.findAll('.admin-nav-link').map((l) => l.attributes('data-route'))).toEqual(['tags'])
  })

  it('highlights only the link of the current route', () => {
    const active = mountPanel().findAll('.admin-nav-link.active')
    expect(active.map((l) => l.attributes('data-route'))).toEqual(['settings-account'])
  })
})
