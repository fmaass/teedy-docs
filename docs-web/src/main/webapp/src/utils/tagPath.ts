import type { Tag } from '../api/tag'

/**
 * A tag's place in the tree as the slash-joined names of its ancestors, the tag last — the same
 * shape the tag maintenance API reports. Nothing keeps tag names unique, so wherever a person must
 * tell tags apart by name ("2024" under Personal and under Business), this is what to show. Two
 * same-named tags under one parent share a path too; only the id tells those apart.
 *
 * Only ancestors in `tags` are named: a parent the caller cannot see ends the chain, as does a
 * parent already visited, so corrupt parent data cannot hang the screen.
 */
export function tagPath(tags: Pick<Tag, 'id' | 'name' | 'parent'>[], id: string): string {
  const byId = new Map(tags.map((tag) => [tag.id, tag]))
  const names: string[] = []
  const seen = new Set<string>()
  let current = byId.get(id)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    names.unshift(current.name)
    current = current.parent ? byId.get(current.parent) : undefined
  }
  return names.join('/')
}
