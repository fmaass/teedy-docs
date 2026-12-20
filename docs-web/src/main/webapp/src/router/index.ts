import {
  createRouter,
  createWebHashHistory,
  isNavigationFailure,
  NavigationFailureType,
  type RouteLocationRaw,
} from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { pageShell } from '../shellPreference'
import { isLeavingDocument, replaceDocument } from '../documentReplacement'

// Pure navigation-guard decision, extracted so it can be unit-tested without a
// router harness. Returns the redirect target, or null to allow navigation.
export function resolveNavGuard(
  meta: { public?: boolean; requiresAdmin?: boolean },
  auth: { isAnonymous: boolean; isAdmin: boolean; serverUnavailable?: boolean },
): RouteLocationRaw | null {
  // #245: the server did not answer who the current user is. That is NOT anonymity, so the check
  // below (which now reports false for this state) would let a protected view mount and fire its own
  // doomed API calls. Route to the public login shell instead, where Login.vue renders the outage
  // surface with a Retry. Public routes are left alone — they render their own errors, and bouncing
  // them here would put the surface in front of a visitor who never asked for a session.
  if (!meta.public && auth.serverUnavailable) {
    return { name: 'login' }
  }
  if (!meta.public && auth.isAnonymous) {
    return { name: 'login' }
  }
  // A non-admin reaching an admin-only route by direct URL is bounced to the
  // documents list rather than mounting the view (and firing its admin-gated
  // API call). Nav-hiding alone does not stop deep links.
  if (meta.requiresAdmin && !auth.isAdmin) {
    return { name: 'documents' }
  }
  return null
}

// Document ids are java.util.UUID strings (DocumentDao.create).
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'

// How far the latest browser navigation moved through the history; undoing one takes as many steps back.
let lastStep = 1

// An address typed or pasted into the tab, or assigned to `location.hash`, opens a new history entry
// that vue-router numbers like the one it was opened from. Going back between the two then looks like no
// move at all, and a page that refuses to be left would be "restored" one entry too far back, outside
// the app. Counting such an entry as the next one keeps the numbers true. This listener is registered
// before the router's own, which relies on them.
function createNumberedHistory() {
  const history = createWebHashHistory()
  history.listen((to, _from, { delta }) => {
    lastStep = delta || 1
    if (delta !== 0) return
    history.state.position = Number(history.state.position) + 1
    history.replace(to)
  })
  return history
}

const history = createNumberedHistory()

const router = createRouter({
  history,
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('../views/Login.vue'),
      meta: { public: true },
    },
    {
      path: '/password-reset/:key',
      name: 'password-reset',
      component: () => import('../views/PasswordReset.vue'),
      props: (route) => ({ resetKey: route.params.key }),
      meta: { public: true },
    },
    // The password-recovery mail still links to the AngularJS-era path, and links already sent
    // stay in inboxes after an upgrade, so this shape must keep resolving.
    {
      path: '/passwordreset/:key',
      redirect: (to) => ({ name: 'password-reset', params: { key: to.params.key } }),
    },
    {
      // Public share-by-URL view — reachable by logged-out visitors.
      path: '/share/:documentId/:shareId',
      name: 'share-view',
      component: () => import('../views/ShareView.vue'),
      props: true,
      meta: { public: true },
    },
    {
      path: '/',
      component: () => import('../views/AppShell.vue'),
      children: [
        {
          path: '',
          redirect: { name: 'documents' },
        },
        // Documents
        {
          path: 'document',
          name: 'documents',
          component: () =>
            pageShell() === 'new'
              ? import('../views/shell/documents/ShellDocumentList.vue')
              : import('../views/document/DocumentList.vue'),
        },
        // Legacy browse route redirects to documents (merged in v2.6)
        {
          path: 'browse',
          redirect: { name: 'documents' },
        },
        // Short document links built outside this UI (bookmarks, other tools). The id is pinned
        // to the UUID shape documents are created with, so a mistyped `document/view` or
        // `document/edit` reaches the not-found page instead of a document view for id "view".
        {
          path: `document/:id(${UUID})`,
          redirect: (to) => ({ name: 'document-view-content', params: { id: to.params.id } }),
        },
        // AngularJS-era addresses whose target still exists under another path.
        {
          path: 'document/search/:search',
          redirect: (to) => ({ name: 'documents', query: { search: to.params.search } }),
        },
        {
          path: 'document/view/:id/content/file/:fileId',
          redirect: (to) => ({
            name: 'document-view-content',
            params: { id: to.params.id },
            query: { file: to.params.fileId },
          }),
        },
        {
          path: 'document/view/:id/file/:fileId',
          redirect: (to) => ({
            name: 'document-view-content',
            params: { id: to.params.id },
            query: { file: to.params.fileId },
          }),
        },
        {
          path: 'document/trash',
          name: 'document-trash',
          component: () => import('../views/document/DocumentTrash.vue'),
        },
        {
          path: 'document/add',
          name: 'document-add',
          component: () => import('../views/document/DocumentEdit.vue'),
        },
        {
          path: 'document/edit/:id',
          name: 'document-edit',
          component: () => import('../views/document/DocumentEdit.vue'),
          props: true,
        },
        {
          path: 'document/view/:id',
          name: 'document-view',
          component: () => import('../views/document/DocumentView.vue'),
          props: true,
          redirect: (to) => ({ name: 'document-view-content', params: to.params }),
          children: [
            {
              path: 'content',
              name: 'document-view-content',
              component: () => import('../views/document/DocumentViewContent.vue'),
            },
            {
              path: 'text',
              name: 'document-view-text',
              component: () => import('../views/document/DocumentViewText.vue'),
            },
            {
              path: 'permissions',
              name: 'document-view-permissions',
              component: () => import('../views/document/DocumentViewPermissions.vue'),
            },
            {
              path: 'workflow',
              name: 'document-view-workflow',
              component: () => import('../views/document/DocumentViewWorkflow.vue'),
            },
            {
              path: 'activity',
              name: 'document-view-activity',
              component: () => import('../views/document/DocumentViewActivity.vue'),
            },
            {
              path: 'comments',
              name: 'document-view-comments',
              component: () => import('../views/document/DocumentViewComments.vue'),
            },
          ],
        },
        // Global activity history (#177). NOT admin-only: every authenticated user gets their
        // own feed, and the backend decides the scope (own rows, or everyone's for an admin).
        {
          path: 'history',
          name: 'history',
          component: () => import('../views/HistoryView.vue'),
        },
        // Tags
        {
          path: 'tag',
          name: 'tags',
          component: () => import('../views/tag/TagList.vue'),
        },
        {
          path: 'tag/:id',
          name: 'tag-edit',
          component: () => import('../views/tag/TagEdit.vue'),
          props: true,
        },
        // Legacy user route redirects to settings (merged in v2.6)
        {
          path: 'user',
          redirect: { name: 'settings-users' },
        },
        // Settings
        {
          path: 'settings',
          component: () => import('../views/settings/SettingsLayout.vue'),
          children: [
            // #64: /settings is a landing hub (grouped, annotated list) for EVERYONE
            // — not an admin-only redirect. No requiresAdmin; the component gates the
            // admin groups internally on auth.isAdmin.
            {
              path: '',
              name: 'settings-hub',
              component: () => import('../views/settings/SettingsHub.vue'),
            },
            {
              path: 'account',
              name: 'settings-account',
              component: () => import('../views/settings/SettingsAccount.vue'),
            },
            {
              path: 'api-keys',
              name: 'settings-api-keys',
              component: () => import('../views/settings/SettingsApiKeys.vue'),
            },
            {
              path: 'config',
              name: 'settings-config',
              component: () => import('../views/settings/SettingsConfig.vue'),
              meta: { requiresAdmin: true },
            },
            {
              path: 'branding',
              name: 'settings-branding',
              component: () => import('../views/settings/SettingsBranding.vue'),
              // Admin-only: every theme mutation the screen drives is admin-gated server-side,
              // and the screen is useless (and misleading) without them.
              meta: { requiresAdmin: true },
            },
            {
              path: 'users',
              name: 'settings-users',
              component: () => import('../views/settings/SettingsUsers.vue'),
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'groups',
              name: 'settings-groups',
              component: () => import('../views/settings/SettingsGroups.vue'),
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'tag-rules',
              name: 'settings-tag-rules',
              component: () => import('../views/settings/SettingsTagRules.vue'),
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'webhooks',
              name: 'settings-webhooks',
              component: () => import('../views/settings/SettingsWebhooks.vue'),
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'ldap',
              name: 'settings-ldap',
              component: () => import('../views/settings/SettingsLdap.vue'),
              // Admin-only: SettingsLdap fires the admin-gated GET /app/config_ldap
              // on mount. The nav item is already admin-hidden, but a direct URL
              // hit would otherwise mount it (the backend 403 the only defence).
              meta: { requiresAdmin: true },
            },
            {
              path: 'oidc',
              name: 'settings-oidc',
              component: () => import('../views/settings/SettingsOidc.vue'),
              // Admin-only: SettingsOidc fires the admin-gated GET /app/config_oidc on
              // mount. Direct-URL hits are backstopped by the backend 403.
              meta: { requiresAdmin: true },
            },
            {
              path: 'metadata',
              name: 'settings-metadata',
              component: () => import('../views/settings/SettingsMetadata.vue'),
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'document-types',
              name: 'settings-document-types',
              component: () => import('../views/settings/SettingsDocumentTypes.vue'),
              meta: { requiresAdmin: true, wideSettings: true },
              // Only the new shell has an entry for it; the old one stays as it is until it goes. The shell
              // of this page decides, not the stored choice, which another tab may have changed.
              beforeEnter: () => pageShell() === 'new' || { name: 'settings-hub' },
            },
            {
              path: 'workflow',
              name: 'settings-workflow',
              component: () => import('../views/settings/SettingsWorkflow.vue'),
              // Admin-only: SettingsWorkflow fires the admin-gated route-model
              // endpoints. The nav item is already admin-hidden; this stops a
              // direct-URL mount by a non-admin.
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'vocabulary',
              name: 'settings-vocabulary',
              component: () => import('../views/settings/SettingsVocabulary.vue'),
              // Admin-only: SettingsVocabulary fires the admin-gated GET /vocabulary
              // (name list) on mount. Nav is already admin-hidden; this stops a
              // direct-URL mount from firing that admin call as a non-admin.
              meta: { requiresAdmin: true },
            },
            {
              path: 'stats',
              name: 'settings-stats',
              component: () => import('../views/settings/SettingsStats.vue'),
              // Admin-only: SettingsStats fires the admin-gated GET /app/stats on mount.
              // Nav is already admin-hidden; this stops a direct-URL mount as a non-admin.
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'monitoring',
              name: 'settings-monitoring',
              component: () => import('../views/settings/SettingsMonitoring.vue'),
              // Admin-only: SettingsMonitoring fires the admin-gated GET /app/log on
              // mount. Nav is already admin-hidden; this stops a direct-URL mount.
              meta: { requiresAdmin: true, wideSettings: true },
            },
            {
              path: 'inbox',
              name: 'settings-inbox',
              component: () => import('../views/settings/SettingsInbox.vue'),
              // Admin-only: SettingsInbox fires the admin-gated GET /app/config_inbox
              // on mount. The nav item is already admin-hidden, but a direct URL hit
              // would otherwise mount it (the backend 403 the only defence).
              meta: { requiresAdmin: true },
            },
            // AngularJS-era settings paths: renamed, or merged into the account page.
            { path: 'user', redirect: { name: 'settings-users' } },
            { path: 'group', redirect: { name: 'settings-groups' } },
            { path: 'security', redirect: { name: 'settings-account' } },
            { path: 'session', redirect: { name: 'settings-account' } },
          ],
        },
        // Without a match nothing renders at all — a blank page with no way out. Living inside
        // the layout keeps it behind the auth guard (no `public` meta), so a signed-out visitor
        // still lands on the login page exactly as an unmatched address did before.
        {
          path: ':pathMatch(.*)*',
          name: 'not-found',
          component: () => import('../views/NotFound.vue'),
        },
      ],
    },
  ],
})

// The screens where visitors identify themselves. Opening one starts no work for an account, even when
// the server still knows a session (a sign-out that failed, a reset link opened while signed in).
const CREDENTIAL_ROUTES: unknown[] = ['login', 'password-reset']

// Whether `to` has to open in a fresh document because an account has been at work in this one.
// During an outage the login screen asks for no credentials, and a load might not reach the server.
function needsFreshDocument(
  to: { name?: unknown },
  auth: { hostsAccount: boolean; serverUnavailable: boolean },
): boolean {
  if (!auth.hostsAccount || !CREDENTIAL_ROUTES.includes(to.name)) return false
  return to.name !== 'login' || !auth.serverUnavailable
}

// Suspends a navigation for good. Refusing it instead (returning false) makes vue-router step the
// browser history back for an address that was typed or set by a 401, which would race the load.
const suspended = () => new Promise<never>(() => {})

// The import has to stay inside this branch: that is what keeps the gallery out of a production build.
if (import.meta.env.DEV) {
  router.addRoute({
    path: '/__component-gallery',
    name: 'component-gallery',
    component: () => import('../dev/component-gallery/ComponentGallery.vue'),
    meta: { public: true },
  })
}

router.beforeEach(async (to) => {
  if (isLeavingDocument()) return suspended()
  const auth = useAuthStore()
  // The next account's credentials are never accepted while something of the previous one is still
  // running. Checked before the session is asked for: after a sign-out the answer could only delay
  // the load.
  if (needsFreshDocument(to, auth)) {
    replaceDocument(router.resolve(to).href)
    return suspended()
  }
  if (!auth.initialized) {
    await auth.fetchCurrentUser()
    if (isLeavingDocument()) return suspended()
  }
  const redirect = resolveNavGuard(to.meta, auth)
  if (redirect) return redirect
  if (!CREDENTIAL_ROUTES.includes(to.name) && !auth.isAnonymous && !auth.serverUnavailable) {
    auth.hostsAccount = true
  }
})

// vue-router puts the address back when a navigation is refused, but not when the address was a redirect:
// the page would stay on screen under the address it did not go to. Such an entry stays in the history,
// where it can be reached again from further away.
router.afterEach((to, from, failure) => {
  const refused = isNavigationFailure(failure, NavigationFailureType.aborted)
  if (refused && to.redirectedFrom && history.location !== from.fullPath) history.go(-lastStep, false)
})

export default router
