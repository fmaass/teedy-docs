import { describe, it, expect, beforeEach } from 'vitest'
import { forgetPageShell } from '../shellPreference'
import { createPinia, setActivePinia } from 'pinia'
import router from './index'
import { useAuthStore } from '../stores/auth'

// Drives the REAL route table through router.push, so redirects and the auth guard both run
// exactly as they do in the app; router.resolve alone would not follow a redirect.

const DOC = '0b5d9a52-6c34-4a8e-9f0e-3d2a1c7b4e10'
const FILE = '7f3e2d1c-0a9b-4c8d-8e7f-6a5b4c3d2e1f'

function signIn(anonymous: boolean) {
  setActivePinia(createPinia())
  const auth = useAuthStore()
  auth.user = anonymous
    ? ({ anonymous: true } as typeof auth.user)
    : ({ anonymous: false, username: 'admin', base_functions: ['ADMIN'] } as typeof auth.user)
  auth.initialized = true
}

async function land(path: string) {
  await router.push(path)
  const r = router.currentRoute.value
  return { name: r.name, params: { ...r.params }, query: { ...r.query } }
}

describe('route table', () => {
  beforeEach(async () => {
    signIn(false)
    // Every case starts from a neutral location, so a same-location push is never a no-op.
    await router.push('/settings/account')
  })

  describe('legacy addresses with a current equivalent', () => {
    it('#/document/<id> opens that document', async () => {
      expect(await land(`/document/${DOC}`)).toMatchObject({
        name: 'document-view-content',
        params: { id: DOC },
      })
    })

    it('#/document/view/<id>/content/file/<fileId> opens that file', async () => {
      expect(await land(`/document/view/${DOC}/content/file/${FILE}`)).toMatchObject({
        name: 'document-view-content',
        params: { id: DOC },
        query: { file: FILE },
      })
    })

    it('#/document/view/<id>/file/<fileId> (the older file shape) opens that file', async () => {
      expect(await land(`/document/view/${DOC}/file/${FILE}`)).toMatchObject({
        name: 'document-view-content',
        params: { id: DOC },
        query: { file: FILE },
      })
    })

    it('#/document/search/<text> opens the list with that search', async () => {
      expect(await land('/document/search/invoice 2024')).toMatchObject({
        name: 'documents',
        query: { search: 'invoice 2024' },
      })
    })

    it.each([
      ['/settings/user', 'settings-users'],
      ['/settings/group', 'settings-groups'],
      ['/settings/security', 'settings-account'],
      ['/settings/session', 'settings-account'],
    ])('%s opens %s', async (path, name) => {
      expect((await land(path)).name).toBe(name)
    })
  })

  // Bookmarks and the documentation link to these, so no regrouping of the settings may move them.
  describe('settings addresses', () => {
    it.each([
      ['/settings', 'settings-hub'],
      ['/settings/account', 'settings-account'],
      ['/settings/api-keys', 'settings-api-keys'],
      ['/settings/config', 'settings-config'],
      ['/settings/branding', 'settings-branding'],
      ['/settings/users', 'settings-users'],
      ['/settings/groups', 'settings-groups'],
      ['/settings/tag-rules', 'settings-tag-rules'],
      ['/settings/webhooks', 'settings-webhooks'],
      ['/settings/ldap', 'settings-ldap'],
      ['/settings/oidc', 'settings-oidc'],
      ['/settings/metadata', 'settings-metadata'],
      ['/settings/workflow', 'settings-workflow'],
      ['/settings/vocabulary', 'settings-vocabulary'],
      ['/settings/stats', 'settings-stats'],
      ['/settings/monitoring', 'settings-monitoring'],
      ['/settings/inbox', 'settings-inbox'],
    ])('%s opens %s', async (path, name) => {
      expect((await land(path)).name).toBe(name)
    })

    it('/settings/document-types opens its page in the new shell and the hub in the old one', async () => {
      localStorage.setItem('teedy-shell', 'new')
      expect((await land('/settings/document-types')).name).toBe('settings-document-types')
      await router.push('/settings/account')
      localStorage.removeItem('teedy-shell')
      forgetPageShell() // the next page
      expect((await land('/settings/document-types')).name).toBe('settings-hub')
    })
  })

  describe('current routes the legacy redirect must not capture', () => {
    it.each([
      ['/document', 'documents'],
      ['/document/trash', 'document-trash'],
      ['/document/add', 'document-add'],
      [`/document/edit/${DOC}`, 'document-edit'],
      [`/document/view/${DOC}`, 'document-view-content'],
      [`/document/view/${DOC}/permissions`, 'document-view-permissions'],
    ])('%s stays %s', async (path, name) => {
      expect((await land(path)).name).toBe(name)
    })

    it('a second path segment that is not a document id is not treated as one', async () => {
      expect((await land('/document/view')).name).toBe('not-found')
      expect((await land('/document/edit')).name).toBe('not-found')
    })
  })

  describe('unknown addresses', () => {
    it.each(['/no-such-page', '/document/file/' + FILE, '/settings/no-such-page', '/a/b/c'])(
      '%s shows the not-found page',
      async (path) => {
        expect((await land(path)).name).toBe('not-found')
      },
    )

    it('still sends a signed-out visitor to the login page', async () => {
      signIn(true)
      expect((await land('/no-such-page')).name).toBe('login')
    })
  })

  describe('edges', () => {
    it('a search whose text is itself a document id stays a search', async () => {
      expect(await land(`/document/search/${DOC}`)).toMatchObject({
        name: 'documents',
        query: { search: DOC },
      })
    })

    it('the AngularJS top-level group list has no equivalent and is not sent to settings', async () => {
      expect((await land('/group')).name).toBe('not-found')
      expect((await land('/user')).name).toBe('settings-users')
    })

    it('of two overlapping navigations the later one wins', async () => {
      const first = router.push(`/document/${DOC}`)
      const second = router.push('/no-such-page')
      await Promise.allSettled([first, second])
      expect(router.currentRoute.value.name).toBe('not-found')
    })
  })

  describe('signed out', () => {
    it('public routes stay public next to the catch-all', async () => {
      signIn(true)
      expect((await land(`/share/${DOC}/${FILE}`)).name).toBe('share-view')
      expect((await land('/password-reset/abc123')).name).toBe('password-reset')
    })

    it('the mailed #/passwordreset/<key> link opens the password-reset form', async () => {
      signIn(true)
      expect(await land('/passwordreset/abc123')).toMatchObject({
        name: 'password-reset',
        params: { key: 'abc123' },
      })
    })
  })
})
