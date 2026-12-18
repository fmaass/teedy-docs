import { describe, it, expect } from 'vitest'
import { matchTagsByName, synonymTreeHit, resolveSynonymTerms } from './tagSynonyms'
import { type Tag } from '../api/tag'

function tag(id: string, name: string, synonyms?: string[]): Tag {
  return { id, name, color: '#000', parent: null, synonyms }
}

const invoice = tag('t1', 'Invoice', ['Rechnung', 'Quittung'])
const receipt = tag('t2', 'Receipt')
const bank = tag('t3', 'Bank')
const archive = tag('t4', 'Archive')
const contract = tag('t5', 'Contract')
const draft = tag('t6', 'Draft')
const all = [invoice, receipt, bank, archive, contract, draft]

/**
 * The one matcher both tag inputs search with (#280) — the document editor's TagPicker and the
 * document list's TagQuickMenu. It answers WHICH tag matched and, when the hit was on a synonym,
 * WHICH synonym, because that is what lets the option say "Invoice (via Rechnung)" rather than
 * silently offering a tag whose name the user did not type.
 */
describe('matchTagsByName', () => {
  // --- carried over from filterTagsByName, which this replaces ---

  it('matches a case-insensitive substring of the tag name', () => {
    const result = matchTagsByName(all, 'ra')
    // "Contract" and "Draft" both contain "ra"; nothing else does by NAME.
    expect(result.map((m) => m.tag.name).sort()).toEqual(['Contract', 'Draft'])
  })

  it('returns every tag unchanged for a blank query', () => {
    expect(matchTagsByName(all, '   ').map((m) => m.tag)).toEqual(all)
  })

  it('returns nothing when the query matches no tag', () => {
    expect(matchTagsByName(all, 'zzz')).toEqual([])
  })

  it('preserves the order of the input list', () => {
    expect(matchTagsByName(all, 'a').map((m) => m.tag.id)).toEqual(['t3', 't4', 't5', 't6'])
  })

  // --- synonyms (#280) ---

  it('finds a tag by one of its synonyms and reports which one', () => {
    const result = matchTagsByName(all, 'Rechnung')
    expect(result).toHaveLength(1)
    expect(result[0].tag.id).toBe('t1')
    expect(result[0].via).toBe('Rechnung')
  })

  it('matches a synonym case-insensitively and by prefix', () => {
    expect(matchTagsByName(all, 'quitt')[0]).toMatchObject({ via: 'Quittung' })
  })

  it('reports no synonym when the tag matched by its own name', () => {
    const result = matchTagsByName(all, 'Invoice')
    expect(result).toEqual([{ tag: invoice, via: null }])
  })

  it('prefers the tag name over a synonym when both match', () => {
    const both = tag('t9', 'Rechnung', ['Rechnungen'])
    expect(matchTagsByName([both], 'Rechnung')).toEqual([{ tag: both, via: null }])
  })

  it('returns a tag once even when several of its synonyms match', () => {
    const many = tag('t9', 'Insurance', ['Versicherung', 'Versicherungen'])
    const result = matchTagsByName([many], 'Versicherung')
    expect(result).toHaveLength(1)
    expect(result[0].via).toBe('Versicherung')
  })

  it('folds accents in synonyms exactly as it does in names', () => {
    const uber = tag('t9', 'Transport', ['Überführung'])
    expect(matchTagsByName([uber], 'uberf')[0]).toMatchObject({ via: 'Überführung' })
  })

  it('treats a tag with no synonyms field as a tag with no synonyms', () => {
    expect(matchTagsByName([receipt], 'Receipt')).toEqual([{ tag: receipt, via: null }])
    expect(matchTagsByName([receipt], 'Rechnung')).toEqual([])
  })
})

/**
 * Which synonym a tag-tree node was found by (#322), for the "(via …)" note beside its name.
 *
 * The note must never appear on a node the tree filter did not itself match, so it tests with the
 * same comparison PrimeVue's Tree filter uses — a locale lower-cased substring — not the
 * accent-folding of the tag inputs above.
 */
describe('synonymTreeHit', () => {
  const defekt = tag('d', 'defekt', ['kaputt', 'hin'])

  it('names the synonym a query reached the tag by', () => {
    expect(synonymTreeHit(defekt, 'kap')).toBe('kaputt')
    expect(synonymTreeHit(defekt, 'KAPUTT')).toBe('kaputt')
  })

  it('names nothing when the tag NAME matched, even if a synonym matches too', () => {
    const both = tag('b', 'Rechnung', ['Rechnungen'])
    expect(synonymTreeHit(both, 'rechnung')).toBeNull()
    expect(synonymTreeHit(defekt, 'def')).toBeNull()
  })

  it('names the FIRST matching synonym, so the note gives one real reason', () => {
    const many = tag('m', 'Insurance', ['Versicherung', 'Versicherungen'])
    expect(synonymTreeHit(many, 'versich')).toBe('Versicherung')
  })

  it('names nothing for a blank query or one nothing matches', () => {
    expect(synonymTreeHit(defekt, '   ')).toBeNull()
    expect(synonymTreeHit(defekt, 'zzz')).toBeNull()
    expect(synonymTreeHit(tag('r', 'Receipt'), 'rec')).toBeNull()
  })

  it('does not fold accents: a query the tree filter does not match gets no note', () => {
    // PrimeVue's filter does not equate "u" with "Ü", so this node is not a match and must not
    // claim to have been reached "via" its synonym.
    const transport = tag('t', 'Transport', ['Überführung'])
    expect(synonymTreeHit(transport, 'uberf')).toBeNull()
    expect(synonymTreeHit(transport, 'überf')).toBe('Überführung')
  })
})

/**
 * The "tag:kaputt → defekt" explanation under the document search (#322).
 *
 * The hint may only ever say what the server did, so it reports a term ONLY when the server's
 * first, mode-independent step resolves it: an exact, case-insensitive match on a synonym of
 * exactly ONE of the caller's visible tags. Prefix and glob resolution, and a term two visible
 * tags answer to, get no hint at all rather than a guess.
 */
describe('resolveSynonymTerms', () => {
  const defekt = tag('d', 'defekt', ['kaputt', 'hin'])
  const invoiceTag = tag('i', 'Invoice', ['Rechnung'])
  const visible = [defekt, invoiceTag]

  it('explains a tag: term that names a synonym', () => {
    expect(resolveSynonymTerms('tag:kaputt', visible)).toEqual([
      { term: 'tag:kaputt', synonym: 'kaputt', tag: defekt, excluded: false },
    ])
  })

  it('explains a !tag: term as an exclusion', () => {
    expect(resolveSynonymTerms('!tag:kaputt', visible)).toEqual([
      { term: '!tag:kaputt', synonym: 'kaputt', tag: defekt, excluded: true },
    ])
  })

  it('matches case-insensitively, as the server does', () => {
    expect(resolveSynonymTerms('tag:KAPUTT', visible)).toEqual([
      { term: 'tag:KAPUTT', synonym: 'kaputt', tag: defekt, excluded: false },
    ])
  })

  it('gives no hint for a prefix or a glob, which only the server resolves', () => {
    expect(resolveSynonymTerms('tag:kap', visible)).toEqual([])
    expect(resolveSynonymTerms('tag:kap*', visible)).toEqual([])
  })

  it('gives no hint for the tag\'s own name: there is nothing to explain', () => {
    expect(resolveSynonymTerms('tag:defekt', visible)).toEqual([])
  })

  it('tokenises like the server: other words around the term are ignored, spaces collapse', () => {
    expect(resolveSynonymTerms('  rechnung   tag:kaputt 2024 ', visible).map((r) => r.term)).toEqual(['tag:kaputt'])
    expect(resolveSynonymTerms('tag:kaputt tag:Rechnung', visible).map((r) => r.tag.id)).toEqual(['d', 'i'])
  })

  it('a term that is not exactly two non-empty colon parts is not a tag term', () => {
    expect(resolveSynonymTerms('tag:kaputt:x', visible)).toEqual([])
    expect(resolveSynonymTerms(':tag:kaputt', visible)).toEqual([])
    expect(resolveSynonymTerms('tag:', visible)).toEqual([])
    expect(resolveSynonymTerms('mytag:kaputt', visible)).toEqual([])
    expect(resolveSynonymTerms('kaputt', visible)).toEqual([])
  })

  it('drops trailing empty colon parts exactly as the server\'s split does', () => {
    // String.split(":") discards trailing empty strings, so the server reads "tag:kaputt:" as
    // the two parts "tag" and "kaputt" and resolves it.
    expect(resolveSynonymTerms('tag:kaputt:', visible).map((r) => r.tag.id)).toEqual(['d'])
  })

  it('a quoted term is not a tag term: the server reads the quote as part of the field', () => {
    expect(resolveSynonymTerms('"tag:kaputt"', visible)).toEqual([])
  })

  it('reports a repeated term once', () => {
    expect(resolveSynonymTerms('tag:kaputt tag:kaputt', visible)).toHaveLength(1)
  })

  it('gives no hint when two visible tags answer to the term', () => {
    // Synonyms are unique only among the tags their author could see; a later grant can make two
    // tags with the same synonym visible to one caller, and the server then returns both.
    const other = tag('o', 'broken', ['kaputt'])
    expect(resolveSynonymTerms('tag:kaputt', [defekt, other])).toEqual([])
    // Likewise a synonym of one tag that is another visible tag's NAME.
    const named = tag('k', 'Kaputt')
    expect(resolveSynonymTerms('tag:kaputt', [defekt, named])).toEqual([])
  })

  it('compares per character like the server, so the Turkish dotted and dotless I agree', () => {
    // The server compares per character (upper, then lower): U+0130 and U+0131 both meet an
    // ASCII i. Lower-casing the whole string would turn U+0130 into "i" plus a combining dot.
    const city = tag('c', 'City', ['İstanbul'])
    expect(resolveSynonymTerms('tag:istanbul', [city]).map((r) => r.tag.id)).toEqual(['c'])
    expect(resolveSynonymTerms('tag:ıstanbul', [city]).map((r) => r.tag.id)).toEqual(['c'])
    // And a letter whose upper case is two letters is not equal to those two letters.
    const street = tag('s', 'Street', ['straße'])
    expect(resolveSynonymTerms('tag:strasse', [street])).toEqual([])
    expect(resolveSynonymTerms('tag:STRAßE', [street]).map((r) => r.tag.id)).toEqual(['s'])
  })

  it('nothing to explain in an empty search or with no tags', () => {
    expect(resolveSynonymTerms('', visible)).toEqual([])
    expect(resolveSynonymTerms('tag:kaputt', [])).toEqual([])
  })
})
