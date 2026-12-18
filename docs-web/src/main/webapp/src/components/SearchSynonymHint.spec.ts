import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import { createI18n } from 'vue-i18n'
import en from '../locale/en.json'
import SearchSynonymHint from './SearchSynonymHint.vue'
import type { Tag } from '../api/tag'

/**
 * The line under the document search that explains a `tag:` term naming a synonym (#322): which
 * tag the term actually searched for, so a result list of "defekt" documents for "tag:kaputt" is
 * not a surprise.
 */

const defekt: Tag = { id: 'd', name: 'defekt', color: '#111111', parent: null, synonyms: ['kaputt'] }
const invoice: Tag = { id: 'i', name: 'Invoice', color: '#222222', parent: null, synonyms: ['Rechnung'] }

function mountHint(searchText: string, tags: Tag[] = [defekt, invoice]) {
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
  return mount(SearchSynonymHint, { props: { searchText, tags }, global: { plugins: [i18n] } })
}

describe('SearchSynonymHint', () => {
  it('names the tag a synonym term searched for', () => {
    const w = mountHint('tag:kaputt')
    expect(w.findAll('.synonym-hint-item').map((e) => e.text())).toEqual([
      'tag:kaputt searches for the tag “defekt” (a synonym)',
    ])
  })

  it('says an excluding term hides that tag', () => {
    const w = mountHint('!tag:Rechnung')
    expect(w.findAll('.synonym-hint-item').map((e) => e.text())).toEqual([
      '!tag:Rechnung excludes the tag “Invoice” (a synonym)',
    ])
  })

  it('one line per synonym term, in the order typed', () => {
    const w = mountHint('tag:Rechnung 2024 tag:kaputt')
    expect(w.findAll('.synonym-hint-item').map((e) => e.text())).toEqual([
      'tag:Rechnung searches for the tag “Invoice” (a synonym)',
      'tag:kaputt searches for the tag “defekt” (a synonym)',
    ])
  })

  it('is an empty polite live region when there is nothing to explain', () => {
    const w = mountHint('tag:kap tag:defekt kaputt')
    const region = w.find('.synonym-hint')
    expect(region.attributes('aria-live')).toBe('polite')
    expect(region.findAll('.synonym-hint-item')).toHaveLength(0)
    // Empty means EMPTY: the address bar spaces its rows with a gap, and only an element with no
    // content at all can cancel its share of it. Vue's list anchors are empty text and comment
    // nodes that render nothing, so emptiness is no child element and no text.
    expect(region.element.children).toHaveLength(0)
    expect(region.element.textContent).toBe('')
  })
})
