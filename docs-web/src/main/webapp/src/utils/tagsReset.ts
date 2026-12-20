/**
 * The tags an update of a document has to send, or null when the user changed none.
 *
 * The backend replaces the whole list by the submitted one, and keeps it when none is submitted. Tags
 * are also assigned by the server, for instance by a rule that matches an uploaded file, and the form
 * does not learn about those. So an untouched selection is not sent at all, and of a changed one only
 * the changes count: they are applied to `current`, the tags the document has now.
 *
 * An empty result is a genuine removal of the last tag, which the backend takes only as
 * `tags_reset=true`.
 *
 * @param chosen the selection in the form
 * @param known the tags the form started from, as loaded or last saved
 */
export function tagsToSend(chosen: string[], known: string[], current: string[]): string[] | null {
  const added = chosen.filter((id) => !known.includes(id))
  const removed = known.filter((id) => !chosen.includes(id))
  if (!added.length && !removed.length) return null
  return [...new Set([...current.filter((id) => !removed.includes(id)), ...added])]
}
