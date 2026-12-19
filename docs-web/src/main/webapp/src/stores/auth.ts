import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { getCurrentUser, login as apiLogin, logout as apiLogout, type UserInfo } from '../api/user'
import { setLocale } from '../i18n'
import { resetThumbnailSession } from '../api/thumbnailReadiness'
import { resetSessionClientState } from '../sessionReset'
import { replaceDocument, setSignOutPending } from '../documentReplacement'
import { isLoginAddress } from '../loginAddress'
import { readDeviceSetting } from '../utils/deviceStorage'

// #245: how long to wait before the single retry of a failed /api/user. Long enough to clear a
// server that is still finishing its boot (the observed trigger — a request that arrives while the
// backend is still warming up), short enough that the router guard the app mounts behind does not
// visibly stall. ONE retry, never a loop: the guard is awaited before mount (#216), so an unbounded
// retry here would be an unbounded boot.
const AVAILABILITY_RETRY_DELAY_MS = 500

interface HttpError {
  response?: { status?: number }
}

/**
 * Is this failure the server being unreachable rather than an answer about the session?
 *
 * A 401/403 is a real answer: there is no session, the user IS anonymous. A 5xx, or a rejection
 * with no response at all (network failure, connection refused, request aborted), answers nothing —
 * treating it as "anonymous" is precisely the #245 defect, because the router guard then bounces a
 * signed-in user to the login page over a transient blip.
 */
function isAvailabilityFailure(error: unknown): boolean {
  const status = (error as HttpError)?.response?.status
  return status === undefined || status >= 500
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// The boot rule in main.ts: the stored explicit choice, else the app's default English. A failed
// chunk load leaves the current language on screen; it must never fail the logout.
async function restoreDeviceLocale(): Promise<void> {
  try {
    await setLocale(readDeviceSetting('teedy-locale') ?? 'en')
  } catch (e) {
    console.warn('Failed to restore this device’s language after sign-out', e)
  }
}

// Where a document replaced for a newly confirmed account goes: where it is, except that an account
// confirmed on the login screen has finished there.
function replacementTarget(): string {
  return isLoginAddress() ? '#/' : window.location.hash || '#/'
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<UserInfo | null>(null)
  const initialized = ref(false)
  // #245: the server could not answer who the current user is, even after the retry. Distinct from
  // "anonymous" — the session is UNKNOWN, not absent — and the router turns it into an outage
  // surface instead of a login form.
  const serverUnavailable = ref(false)
  // A signed-in account has opened a page of the app in this document. Set by the router and true for
  // the life of the document: its requests may still be running after the session has ended.
  const hostsAccount = ref(false)

  // An unreachable server does NOT make the visitor anonymous: reporting it as such is what let a
  // transient 5xx log a signed-in user out (#245). While the outage state is set this getter stays
  // false and the router's availability branch (src/router/index.ts) decides what to render.
  const isAnonymous = computed(() => !serverUnavailable.value && (!user.value || user.value.anonymous))
  const isAdmin = computed(() => user.value?.base_functions?.includes('ADMIN') ?? false)
  const username = computed(() => user.value?.username ?? '')
  // R-042: GET /api/user sets is_default_password to true only when the current
  // user is an admin AND the admin account still holds the built-in default
  // password. Backend already gates it on ADMIN, so this getter mirrors the raw
  // signal; the banner uses it to warn until the password is changed.
  const hasDefaultPassword = computed(
    () => !isAnonymous.value && (user.value?.is_default_password ?? false),
  )

  // #245: one attempt, and — only when the failure says nothing about the session — exactly one
  // more after a short pause. A retry that fails again rethrows, so the caller classifies the
  // SECOND outcome: a 401 on the retry is still an ordinary anonymous session.
  async function loadCurrentUser(): Promise<UserInfo> {
    try {
      const { data } = await getCurrentUser()
      return data
    } catch (error) {
      if (!isAvailabilityFailure(error)) {
        throw error
      }
      await delay(AVAILABILITY_RETRY_DELAY_MS)
      const { data } = await getCurrentUser()
      return data
    }
  }

  // Who the session belongs to; anonymous and no user at all are the same nobody.
  function accountOf(u: UserInfo | null): string | null {
    return u && !u.anonymous ? u.username : null
  }

  // The account the server last CONFIRMED. Kept apart from `user`, which an outage clears: an
  // outage says nothing about who is signed in, so it must not become the baseline.
  let lastConfirmedAccount: string | null = null

  // The first account confirmed in this document. Unlike the one above, a sign-out or an expired
  // session does not clear it.
  let documentAccount: string | null = null

  // Whether the UI language on screen was seeded from the signed-in account's server preference
  // (#82) rather than chosen on this device — logout puts the device's own back, as it does for
  // dark mode.
  let localeSeededFromServer = false

  async function fetchCurrentUser() {
    let fetched: UserInfo | null = null
    serverUnavailable.value = false
    try {
      fetched = await loadCurrentUser()
      user.value = fetched
    } catch (error) {
      // The session is unknown either way, so the user is cleared either way; what differs is what
      // the app is allowed to CONCLUDE from it. An availability failure raises the outage flag and
      // keeps isAnonymous false, so nothing downstream renders "you are logged out".
      user.value = null
      serverUnavailable.value = isAvailabilityFailure(error)
    }
    // A different account (or none) now holds the browser: per-session client state must not carry
    // over. An outage says nothing about the account, so it ends nothing.
    if (!serverUnavailable.value) {
      const account = accountOf(user.value)
      if (account !== lastConfirmedAccount) {
        resetThumbnailSession()
        // Covers a change that never went through logout() (an expired session, then someone else
        // signing in). The same account re-confirmed keeps its cache: clearing it would refetch
        // every query for nothing.
        resetSessionClientState(account !== null)
      }
      lastConfirmedAccount = account
      if (account !== null) {
        documentAccount ??= account
        if (account !== documentAccount) replaceDocument(replacementTarget())
      }
    }
    initialized.value = true

    // #82: seed the UI locale from the server-side preference ONLY when there is no explicit
    // on-device choice. An explicit local choice (localStorage 'teedy-locale', written when the
    // user picks a language) always wins and is never overwritten; the server value only seeds a
    // fresh device / new login. Runs at initial routing and after login (both call this).
    //
    // DELIBERATELY outside the auth try/catch above: setLocale lazy-loads a translation chunk and
    // can reject (network hiccup, missing chunk). That failure must NEVER clear the already-loaded
    // user or flip the session to anonymous — an i18n load error is not an auth error. Its own
    // try/catch swallows-and-logs and touches no auth state.
    if (fetched?.locale && !readDeviceSetting('teedy-locale')) {
      try {
        await setLocale(fetched.locale)
        localeSeededFromServer = true
      } catch (e) {
        console.warn('Failed to seed UI locale from the server preference; keeping the current locale', e)
      }
    }

    // #147: seed the dark-mode preference from the server-side value ONLY when there is no explicit
    // on-device choice, and apply the `.dark-mode` class LIVE so a fresh device themes with no reload.
    // Local-choice-always-wins: the header toggle persists 'true' OR 'false' to localStorage, and BOTH
    // count as an explicit choice — so the guard is `=== null` (not a truthiness check), otherwise a
    // device that explicitly chose light mode ('false') would be re-seeded to the server's dark value.
    // Like the locale seed, the server value is NOT written to localStorage: localStorage stays the
    // record of an explicit on-device choice only, and the server re-seeds the live class each login.
    if (typeof fetched?.dark_mode === 'boolean' && readDeviceSetting('teedy-dark-mode') === null) {
      document.documentElement.classList.toggle('dark-mode', fetched.dark_mode)
    }
  }

  // `code` is the optional TOTP 2FA validation code, forwarded to the API when the
  // backend has challenged the login with "ValidationCodeRequired". A rejection here
  // propagates to the caller so the login view can reveal the code field / show a
  // wrong-code error.
  async function login(username: string, password: string, remember: boolean, code?: string) {
    // Before the credential changes: the login response installs the new cookie before /user says
    // whose it is, and a poll in between would ask about the previous account's documents with it.
    resetThumbnailSession()
    await apiLogin(username, password, remember, code)
    await fetchCurrentUser()
  }

  // RP-initiated logout: the backend returns the provider end_session_endpoint as
  // logout_url when the session was OIDC-backed. Returned to the caller so the UI
  // can navigate the browser there to end the IdP session too.
  async function logout(): Promise<string | null> {
    let logoutUrl: string | null = null
    setSignOutPending(true)
    try {
      const { data } = await apiLogout()
      logoutUrl = (data as { logout_url?: string })?.logout_url ?? null
    } finally {
      setSignOutPending(false)
      user.value = null
      initialized.value = false
      lastConfirmedAccount = null
      resetThumbnailSession()
      resetSessionClientState(false)
      // A deliberate sign-out clears the outage state too: the next fetch decides afresh, and an
      // outage flag surviving into a logged-out app would show the error surface instead of the form.
      serverUnavailable.value = false
      // #147 follow-up: fetchCurrentUser applies the SERVER's dark-mode preference as a live class on
      // <html> without writing it to localStorage. The session is over here, before the document is
      // replaced (or the identity provider answers), so what is still on screen must not keep the
      // previous user's theme. Reset to this device's own explicit choice,
      // using exactly the boot rule in main.ts (dark only when the stored value is the string 'true'),
      // so a device that never chose keeps the light default.
      document.documentElement.classList.toggle(
        'dark-mode',
        readDeviceSetting('teedy-dark-mode') === 'true',
      )
      // Same for the language: back to the device's explicit choice, or the app default.
      if (localeSeededFromServer) {
        localeSeededFromServer = false
        void restoreDeviceLocale()
      }
    }
    return logoutUrl
  }

  return {
    user,
    initialized,
    serverUnavailable,
    hostsAccount,
    isAnonymous,
    isAdmin,
    username,
    hasDefaultPassword,
    fetchCurrentUser,
    login,
    logout,
  }
})
