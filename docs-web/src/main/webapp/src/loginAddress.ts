/**
 * Whether the browser's address is the login screen, whatever its query. Read from the address and
 * not from the router, which has no current route yet while the app starts. Accepts every spelling
 * the router resolves to that route: no leading slash, a trailing slash, any case.
 */
export function isLoginAddress(): boolean {
  return /^#\/?login\/?(\?|#|$)/i.test(window.location.hash)
}
