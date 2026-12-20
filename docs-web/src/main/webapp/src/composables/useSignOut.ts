import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'
import { leaveDocumentFor } from '../documentReplacement'
import { confirmSignOut } from '../leaveQuestions'
import { appearanceSaved } from './useAppearance'

const LONGEST_WAIT = 2000

/** Signs out from whichever shell asks: first the question about unsaved work, then the session. */
export function useSignOut() {
  const router = useRouter()
  const auth = useAuthStore()

  return async function signOut() {
    if (!(await confirmSignOut())) return
    // The session is what lets a choice made a moment ago reach the account.
    const saved = appearanceSaved(LONGEST_WAIT)
    if (saved) await saved
    let logoutUrl: string | null = null
    try {
      logoutUrl = await auth.logout()
    } catch (e) {
      // What this account had on screen goes either way. Whether the session is over is for the server to
      // say, so the login screen asks it before it looks like being signed out.
      console.warn('The sign-out request failed', e)
      router.push({ name: 'login', query: { local: '1', signout: 'failed' } })
      return
    }
    if (logoutUrl) {
      // RP-initiated logout: hand off to the IdP end_session_endpoint so the SSO
      // session is terminated too (it redirects back to us afterwards).
      leaveDocumentFor(logoutUrl)
      return
    }
    // Land on the local login form, not straight back into an SSO auto-redirect loop.
    router.push({ name: 'login', query: { local: '1' } })
  }
}
