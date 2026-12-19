import { loadDocument } from './loadDocument'

// Work started for an account outlives its sign-out: a pending request's handler can still navigate,
// show a message or send further requests, and would do so in the next account's session. A document
// an account has worked in is therefore never handed to another one. It is replaced, which ends
// everything still running in it.

let leaving = false
let signOutPending = false

// A page the browser brings back from its back/forward cache is in use again.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) leaving = false
})

/** Whether this document is on its way out: nothing in it may start a navigation any more. */
export function isLeavingDocument(): boolean {
  return leaving
}

/** Set while a sign-out waits for its answer, which names where the browser goes next. */
export function setSignOutPending(pending: boolean): void {
  signOutPending = pending
}

/** Whether the browser's next address is already decided, so that a 401 must not choose another. */
export function isDestinationDecided(): boolean {
  return leaving || signOutPending
}

/** Load `href` in a fresh document, once: the first request decides where the browser goes. */
export function replaceDocument(href: string): void {
  if (leaving) return
  leaving = true
  loadDocument(href)
}

/**
 * Hand the browser to another site. Until that site answers, this document still runs, and a load
 * requested by a late navigation would cancel the hand-over.
 */
export function leaveDocumentFor(url: string): void {
  leaving = true
  window.location.href = url
}
