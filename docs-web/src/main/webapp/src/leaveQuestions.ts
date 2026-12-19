// A page that can hold unsaved work registers here, so that what ends the session from outside the page
// can reach it: a sign-out has to ask while the session still exists, and an expired session has to
// get past a question that is already open. Kept free of components and stores, because the API client
// imports it.
export interface LeaveGuard {
  /** True when the page may be left. Asks the user only when there is something to lose. */
  confirmLeave: () => Promise<boolean | null>
  /** The server no longer knows the session; nothing may wait for the user any more. */
  onSessionExpired: () => void
}

const guards = new Set<LeaveGuard>()
let sessionExpired = false
let confirmingSignOut = false

/** Returns the unregister function. */
export function registerLeaveGuard(guard: LeaveGuard): () => void {
  // A page opened after an expiry belongs to the session that followed it.
  sessionExpired = false
  guards.add(guard)
  return () => guards.delete(guard)
}

export function reportSessionExpired(): void {
  sessionExpired = true
  guards.forEach((guard) => guard.onSessionExpired())
}

export function isSessionExpired(): boolean {
  return sessionExpired
}

/**
 * Whether a sign-out may go ahead. To be asked before the session is ended: afterwards the document is
 * replaced whatever the answer. False as well for a repeated click while the first still waits.
 */
export async function confirmSignOut(): Promise<boolean> {
  if (confirmingSignOut) return false
  confirmingSignOut = true
  try {
    for (const guard of guards) {
      if (!(await guard.confirmLeave())) return false
    }
    return true
  } finally {
    confirmingSignOut = false
  }
}
