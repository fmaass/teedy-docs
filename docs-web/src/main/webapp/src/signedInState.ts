import { getCurrentUser } from './api/user'

/** `unknown` is everything the server did not clearly say, and never to be read as signed out. */
export type SignedInState = 'somebody' | 'nobody' | 'unknown'

const TIMEOUT_MS = 10_000

/**
 * Ask the server whether this browser is signed in, to confirm a sign-out.
 *
 * Stricter than the auth store, which treats every refusal as nobody and may, because the worst that
 * follows there is a needless login form. Here that form would hide a session that is still open. For a
 * session that has ended the server answers 200 and names nobody. It refuses only credentials that are
 * still valid (a failed CSRF check, two accounts at once), so no refusal proves anything. A proxy can
 * answer in its place, with a status of its own or with a page.
 */
export async function askSignedInState(): Promise<SignedInState> {
  try {
    const { status, data } = await getCurrentUser(TIMEOUT_MS)
    if (status !== 200) return 'unknown'
    if (data?.anonymous === true) return 'nobody'
    return data?.anonymous === false && data.username ? 'somebody' : 'unknown'
  } catch {
    return 'unknown'
  }
}
