// Client state that belongs to ONE signed-in account (the query cache, a store's filters) registers
// here to be dropped when the account changes. Kept free of imports so the auth store and the
// stores can reach it without pulling in the QueryClient (or each other).
type SessionResetHandler = (sessionStarted: boolean) => void

const handlers = new Set<SessionResetHandler>()

/** Register `handler` to run on every account change; returns the unregister function. */
export function onSessionReset(handler: SessionResetHandler): () => void {
  handlers.add(handler)
  return () => handlers.delete(handler)
}

/**
 * Drop everything the client holds for the account that just left the browser.
 *
 * The document is replaced before another account can sign in, but not at this very moment: until the
 * load happens, and when an account signs in where a session was found still alive, the previous
 * account's cached queries (its tag names, its document list) and its tag selection would otherwise
 * stay in memory and on screen.
 *
 * `sessionStarted`: an account now holds the browser (as opposed to logout, or a session found
 * expired), so what is still on screen may be fetched again for it.
 */
export function resetSessionClientState(sessionStarted: boolean): void {
  for (const handler of handlers) handler(sessionStarted)
}
