import { readonly, ref, type Ref } from 'vue'

export interface FilterableTreeNode {
  key: string
  label?: string
  data?: unknown
  children?: FilterableTreeNode[]
}

/**
 * The text a tag is found by in the tag trees' type-ahead filter: its name and its synonyms
 * (#322). One function for both trees so that what a tag is found by is decided in one place.
 *
 * One name per line: the Tree filter tests a substring of this text, and a newline can neither
 * appear in a tag name or synonym (they hold no whitespace) nor be typed into the one-line filter
 * box, so every match lies inside a single name. A space join would let "t k" match "defekt kaputt".
 */
export function tagSearchText(tag: { name: string; synonyms?: string[] }): string {
  return [tag.name, ...(tag.synonyms ?? [])].join('\n')
}

function isTagLike(data: unknown): data is { name: string; synonyms?: string[] } {
  return !!data && typeof (data as { name?: unknown }).name === 'string'
}

/**
 * Expansion handling for a PrimeVue Tree with its built-in filter.
 *
 * The filter must REVEAL matches nested under collapsed parents (#279, #323): PrimeVue's
 * filter winnows the rendered nodes to matches and their ancestors, but leaves expansion
 * entirely to expandedKeys, so a matching child would stay invisible inside a collapsed
 * parent. While a query is active every parent is force-expanded (the filtered tree holds
 * only matching branches, so this reveals exactly the matches); the expansion from before
 * the query is restored once it is cleared.
 *
 * Wire `onTreeFilterInput` to the Tree's native `input` event — it falls through to the
 * Tree's root element and the filter box is the only input the Tree renders — rather than
 * the component's `filter` event, which fires on keyup only and would miss a mouse-driven
 * paste or cut.
 */
export function useTreeFilterExpansion(
  expandedKeys: Ref<Record<string, boolean>>,
  nodes: () => readonly FilterableTreeNode[],
) {
  const isFiltering = ref(false)
  // The live query, so a node can say which of its synonyms it was found by.
  const query = ref('')
  let preFilterExpandedKeys: Record<string, boolean> | null = null

  function allParentKeys(): Record<string, boolean> {
    const keys: Record<string, boolean> = {}
    const walk = (list: readonly FilterableTreeNode[]) => {
      for (const node of list) {
        if (node.children?.length) {
          keys[node.key] = true
          walk(node.children)
        }
      }
    }
    walk(nodes())
    return keys
  }

  function onTreeFilterInput(event: Event) {
    const input = event.target as HTMLInputElement | null
    if (!input || typeof input.value !== 'string') return
    query.value = input.value
    if (input.value.trim().length > 0) {
      preFilterExpandedKeys ??= { ...expandedKeys.value }
      isFiltering.value = true
      expandedKeys.value = allParentKeys()
    } else if (preFilterExpandedKeys) {
      expandedKeys.value = preFilterExpandedKeys
      preFilterExpandedKeys = null
      isFiltering.value = false
    }
  }

  /**
   * An expansion decided outside the tree (e.g. ancestors of a tag just selected). During a
   * search it goes into the saved expansion, so the results stay open now and the newly
   * revealed branch is still open after the query is cleared.
   */
  function setBaseExpandedKeys(keys: Record<string, boolean>) {
    if (preFilterExpandedKeys) preFilterExpandedKeys = { ...keys }
    else expandedKeys.value = { ...keys }
  }

  /**
   * Forget any search and show `keys`: for when the Tree is replaced by one whose filter box
   * starts empty, so the saved expansion would otherwise outlive the query it belonged to.
   */
  function endSearch(keys: Record<string, boolean>) {
    preFilterExpandedKeys = null
    query.value = ''
    isFiltering.value = false
    expandedKeys.value = { ...keys }
  }

  function filterBy(node: FilterableTreeNode): string {
    return isTagLike(node.data) ? tagSearchText(node.data) : String(node.label ?? '')
  }

  return {
    onTreeFilterInput,
    isFiltering: readonly(isFiltering),
    query: readonly(query),
    setBaseExpandedKeys,
    endSearch,
    filterBy,
  }
}
