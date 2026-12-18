// Searching tags by name OR synonym (#280).
//
// A tag can carry alternative names, and typing one of them has to offer the TAG — "Rechnung"
// offers Invoice, and the option says so. That is one rule, and it is used by both tag inputs:
// the document editor's TagPicker and the document list's TagQuickMenu. It lives here rather
// than in either of them because a matcher that existed twice would drift, and the two inputs
// already drifted once before they were unified (#182).
//
// This replaces `filterTagsByName` in utils/tagQuickMenu.ts and the private `foldForSearch`
// filter inside TagPicker.vue, which were the two copies.

import { type Tag } from '../api/tag'

/** A tag the query reached, and the name it reached it by. */
export interface TagNameMatch {
  tag: Tag
  /**
   * The synonym that matched, or null when the tag's OWN name did. Null is what tells a caller
   * to render the plain tag name; a value is what it puts in the "(via …)" label.
   */
  via: string | null
}

/**
 * Accent-folded, lower-cased comparison key.
 *
 * <p>Taken from TagPicker, where it replaced PrimeVue's built-in `contains` filter: that folded
 * accents through a Latin-1/Latin-Extended-A lookup table, so a German user typing "uber" found
 * "Über". Canonical decomposition reproduces it for every accented letter that decomposes, which
 * covers the diacritics of all twelve shipped locales. It does NOT fold the stroked/ligature
 * letters that have no decomposition (Ø, Ł, Đ, Æ, Œ) — those still match on themselves, they
 * just no longer match their unstroked spelling.
 */
export function foldForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase()
}

/**
 * The tags a search box query reaches, in the order of the input list, each once.
 *
 * A blank query reaches every tag (the inputs show the full list to scroll). Otherwise the query
 * is an accent-folded, case-insensitive SUBSTRING of one of the tag's names — which is what the
 * two inputs already did with tag names, extended to synonyms.
 *
 * The tag's own name is tested first, so a tag whose NAME matches is never labelled as reached
 * "via" a synonym it also happens to match; and the first synonym that matches wins, so the
 * label names a real, single reason.
 *
 * @param tags Candidate tags (the caller narrows them first — the quick menu passes only the
 *             tags not already on the document)
 * @param query Raw search text
 */
export function matchTagsByName(tags: Tag[], query: string): TagNameMatch[] {
  const needle = foldForSearch(query.trim())
  if (!needle) {
    return tags.map((tag) => ({ tag, via: null }))
  }
  const matches: TagNameMatch[] = []
  for (const tag of tags) {
    if (foldForSearch(tag.name).includes(needle)) {
      matches.push({ tag, via: null })
      continue
    }
    const via = (tag.synonyms ?? []).find((synonym) => foldForSearch(synonym).includes(needle))
    if (via !== undefined) {
      matches.push({ tag, via })
    }
  }
  return matches
}

/**
 * The synonym a tag-tree node was found by, for the "(via …)" note beside its name (#322), or
 * null when the query reached it by its own name, or not at all.
 *
 * <p>The comparison is deliberately PrimeVue's Tree filter — a locale lower-cased substring — and
 * not {@link foldForSearch}: the note explains why the TREE kept a node, so it must never appear
 * on a node that filter did not match (it does not equate "u" with "Ü"). The name is tested
 * first, as in {@link matchTagsByName}, so the note never names a synonym of a tag whose name
 * matched anyway.
 */
export function synonymTreeHit(tag: { name: string; synonyms?: string[] }, query: string): string | null {
  const needle = query.trim().toLocaleLowerCase()
  if (!needle || tag.name.toLocaleLowerCase().includes(needle)) return null
  return (tag.synonyms ?? []).find((synonym) => synonym.toLocaleLowerCase().includes(needle)) ?? null
}

/** A `tag:`/`!tag:` term of the document search that names a synonym, and the tag it reaches. */
export interface SynonymResolution {
  /** The term as typed, e.g. `tag:kaputt`. */
  term: string
  /** The synonym of {@link tag} the term names, in the tag's own spelling. */
  synonym: string
  tag: Tag
  /** True for `!tag:` — the term hides the tag's documents rather than requiring them. */
  excluded: boolean
}

/**
 * One code point folded the way Java's {@code Character.toLowerCase(Character.toUpperCase(cp))}
 * folds it. JavaScript only offers FULL case mapping, which can turn one letter into two (ß → SS,
 * İ → i + combining dot); the server's simple mapping never does. Where the full upper case grows,
 * the simple one is the letter itself; where the full lower case grows (only U+0130), the simple
 * one is its first code point, the plain i.
 */
function foldCodePoint(cp: string): string {
  const upper = cp.toUpperCase()
  const simpleUpper = [...upper].length === 1 ? upper : cp
  return [...simpleUpper.toLowerCase()][0]
}

/**
 * Java's {@code String.equalsIgnoreCase}: same length and, code point by code point, equal after
 * the per-character fold. Per character rather than lower-casing the whole string because no
 * whole-string fold agrees with the server for the Turkish dotted and dotless I.
 */
function equalsIgnoreCaseLikeServer(a: string, b: string): boolean {
  const left = [...a]
  const right = [...b]
  if (left.length !== right.length) return false
  return left.every((cp, i) => cp === right[i] || foldCodePoint(cp) === foldCodePoint(right[i]))
}

/** Java's {@code String.split(regex)}: trailing empty strings are dropped, leading ones kept. */
function splitLikeServer(text: string, separator: RegExp): string[] {
  const parts = text.split(separator)
  while (parts.length > 0 && parts[parts.length - 1] === '') parts.pop()
  return parts
}

/**
 * The `tag:`/`!tag:` terms of a document search that name a synonym, for the line under the search
 * bar that explains "tag:kaputt → defekt" (#322). The result list itself is never changed.
 *
 * <p>The hint must say only what the server did. The server splits the search on spaces, takes a
 * term as a criterion only when it splits on ':' into exactly two non-empty parts, and resolves a
 * tag term first by an EXACT, case-insensitive comparison against every name and synonym of the
 * caller's readable tags — the same tags /tag/list gives this caller — before, and independent
 * of, any glob or prefix matching. So a term is reported only when that first step answers with
 * exactly ONE tag, and through a synonym rather than its name. Two tags answering to one word is
 * possible (synonyms are unique only among the tags their author could see) and the server then
 * uses both: no hint, rather than one that names half the answer. Prefix and glob terms get no
 * hint at all; explaining those would mean a second implementation of the search.
 *
 * <p>The hint reads the tag list the trees use and is as fresh as it is: a synonym changed in
 * another session shows up here when that list is next refetched.
 *
 * @param searchText The free text of the search, as sent
 * @param tags The caller's readable tags (from /tag/list)
 */
export function resolveSynonymTerms(searchText: string, tags: Tag[]): SynonymResolution[] {
  const resolutions: SynonymResolution[] = []
  const seen = new Set<string>()
  for (const term of splitLikeServer(searchText, / +/)) {
    const params = splitLikeServer(term, /:/)
    if (params.length !== 2 || !params[0] || !params[1]) continue
    const [field, value] = params
    if (field !== 'tag' && field !== '!tag') continue

    const hits: { tag: Tag; synonym: string | null }[] = []
    for (const tag of tags) {
      if (equalsIgnoreCaseLikeServer(value, tag.name)) {
        hits.push({ tag, synonym: null })
        continue
      }
      const synonym = (tag.synonyms ?? []).find((s) => equalsIgnoreCaseLikeServer(value, s))
      if (synonym !== undefined) hits.push({ tag, synonym })
    }
    if (hits.length !== 1 || hits[0].synonym === null) continue

    const excluded = field === '!tag'
    const key = `${excluded}:${hits[0].tag.id}:${hits[0].synonym}`
    if (seen.has(key)) continue
    seen.add(key)
    resolutions.push({ term, synonym: hits[0].synonym, tag: hits[0].tag, excluded })
  }
  return resolutions
}
