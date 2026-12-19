/**
 * Replace the running document with a fresh load of `href`, in place of the current history entry.
 *
 * `location.href = …` would not do: in hash history only the fragment differs, so the browser would
 * move within the same document and keep everything in it alive.
 */
export function loadDocument(href: string): void {
  window.history.replaceState(null, '', href)
  window.location.reload()
}
