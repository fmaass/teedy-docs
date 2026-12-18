// Is the name being typed into a create form already a tag the user can see? (#315)
//
// The server lets two tags share a name — on purpose, two branches may each want an "Invoices"
// child — so a second one made by accident went unnoticed until it showed up twice. The create
// forms now warn while the name is typed, and never block.
//
// The answer is computed ONLY over the tag list the screen already holds, which is GET /tag/list:
// the tags the user can read. Nothing here asks the server about a name. A server-side "does this
// name exist" check would answer for tags the user cannot see, and the create field would become a
// way to probe for them — the same reason a synonym clash with an invisible tag looks exactly like
// no clash at all (TagSynonymUtil). A duplicate the user cannot see therefore produces no signal.

import { type Tag } from '../api/tag'

/** A visible tag whose name equals the typed one, and where it sits in the tree. */
export interface TagNameDuplicate {
  tag: Tag
  /**
   * Names from the root down to the tag itself. It stops at the last ancestor the user can see:
   * the list omits a parent the user cannot read, and an id that is not in the list is never
   * shown, so the path discloses nothing the tree on the same screen does not.
   */
  path: string[]
}

/**
 * The comparison key of a tag name: the name the server would STORE (invisible format characters
 * removed, edges trimmed — TagNameNormalizer), lower-cased.
 *
 * Plain `toLowerCase`, not `toLocaleLowerCase`: the result must not depend on the browser's
 * locale. And no accent folding — that is what the tag SEARCH does (tagSynonyms.foldForSearch),
 * but "Über" and "Uber" are two different names to the server, so warning on one for the other
 * would claim a duplicate that is not there.
 */
export function normalizeTagName(raw: string): string {
  return raw.replace(/\p{Cf}/gu, '').trim().toLowerCase()
}

/** The tag's path from the root, through visible ancestors only. */
function pathOf(tag: Tag, byId: Map<string, Tag>): string[] {
  const path = [tag.name]
  const seen = new Set([tag.id])
  let parentId = tag.parent
  while (parentId) {
    const parent = byId.get(parentId)
    // A parent id the list does not hold is a tag the user cannot see; a repeat is a cycle.
    if (!parent || seen.has(parent.id)) break
    seen.add(parent.id)
    path.unshift(parent.name)
    parentId = parent.parent
  }
  return path
}

/**
 * The tags among `tags` whose NAME equals `rawName` once both are normalised, in list order.
 *
 * Synonyms are deliberately not compared: a new tag named like an existing synonym is refused by
 * the server outright (TagNameIsSynonym), which the form already reports as an error.
 *
 * @param tags The tags the user can see — the screen's GET /tag/list result
 * @param rawName The name as typed
 */
export function findVisibleNameDuplicates(tags: Tag[], rawName: string): TagNameDuplicate[] {
  const needle = normalizeTagName(rawName)
  if (!needle) return []
  const matches = tags.filter((tag) => normalizeTagName(tag.name) === needle)
  if (matches.length === 0) return []
  const byId = new Map(tags.map((tag) => [tag.id, tag]))
  return matches.map((tag) => ({ tag, path: pathOf(tag, byId) }))
}
