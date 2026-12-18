import { describe, it, expect } from 'vitest'
import { findVisibleNameDuplicates, normalizeTagName } from './tagNameDuplicates'
import { type Tag } from '../api/tag'

function tag(id: string, name: string, parent: string | null = null, synonyms?: string[]): Tag {
  return { id, name, color: '#000', parent, synonyms }
}

const finance = tag('t-fin', 'Finance')
const invoice = tag('t-inv', 'Invoice', 't-fin', ['Rechnung'])
const uber = tag('t-uber', 'Über')
const contract = tag('t-con', 'Contract')
const all = [finance, invoice, uber, contract]

const names = (tags: Tag[], typed: string) =>
  findVisibleNameDuplicates(tags, typed).map((d) => d.tag.id)

/**
 * The tag-creation warning (#315): typing the name of a tag the user can already see says so,
 * so an accidental re-creation is noticed. The comparison has to be the SERVER's — the name the
 * server would store compared case-insensitively — or the warning would fire on names that are
 * not duplicates and miss ones that are.
 */
describe('findVisibleNameDuplicates — what counts as the same name', () => {
  it('finds the tag whose name is typed exactly', () => {
    expect(names(all, 'Invoice')).toEqual(['t-inv'])
  })

  it('ignores case, as two names differing only in case read as the same tag', () => {
    expect(names(all, 'iNVOICE')).toEqual(['t-inv'])
  })

  it('ignores whitespace on the edges, which the server trims before storing', () => {
    expect(names(all, '  Invoice\t')).toEqual(['t-inv'])
  })

  it('ignores invisible format characters, which the server strips before storing', () => {
    expect(names(all, 'In​voice')).toEqual(['t-inv'])
    expect(names(all, '﻿Invoice‍')).toEqual(['t-inv'])
  })

  it('does not fold accents: "Uber" and "Über" are two different names to the server', () => {
    expect(names(all, 'Uber')).toEqual([])
    expect(names(all, 'über')).toEqual(['t-uber'])
  })

  it('compares whole names, never a prefix or substring', () => {
    expect(names(all, 'Inv')).toEqual([])
    expect(names(all, 'Invoices')).toEqual([])
  })

  it('does not count a synonym — a name equal to a synonym is the server\'s own refusal', () => {
    expect(names(all, 'Rechnung')).toEqual([])
  })

  it('finds nothing for an empty, blank or invisible-only name', () => {
    expect(names(all, '')).toEqual([])
    expect(names(all, '   ')).toEqual([])
    expect(names(all, '​')).toEqual([])
  })

  it('finds every same-named tag, in list order, whatever their parents', () => {
    const second = tag('t-inv2', 'invoice')
    expect(names([invoice, contract, second], 'INVOICE')).toEqual(['t-inv', 't-inv2'])
  })

  it('normalises the STORED names too: a tag saved with a zero-width character before the rule', () => {
    const legacy = tag('t-legacy', 'Re\u200Bport')
    expect(names([legacy], 'report')).toEqual(['t-legacy'])
  })

  it('finds nothing in a list that lacks the tag — a tag the user cannot see is not there', () => {
    expect(names([finance, contract], 'Invoice')).toEqual([])
  })
})

describe('findVisibleNameDuplicates — the path shown for each match', () => {
  it('is the chain of names from the root down to the match', () => {
    expect(findVisibleNameDuplicates(all, 'invoice')[0].path).toEqual(['Finance', 'Invoice'])
  })

  it('is the name alone for a root tag', () => {
    expect(findVisibleNameDuplicates(all, 'contract')[0].path).toEqual(['Contract'])
  })

  it('stops at the last visible ancestor when the parent is omitted', () => {
    // GET /tag/list leaves `parent` out when the parent is a tag the user cannot read.
    const orphan = tag('t-orphan', 'Invoice', null)
    expect(findVisibleNameDuplicates([orphan], 'Invoice')[0].path).toEqual(['Invoice'])
  })

  it('never shows a parent id that is not in the visible list', () => {
    const hiddenParent = tag('t-child', 'Invoice', 'secret-parent-id')
    const [match] = findVisibleNameDuplicates([hiddenParent], 'Invoice')
    expect(match.path).toEqual(['Invoice'])
    expect(match.path.join(' ')).not.toContain('secret-parent-id')
  })

  it('terminates on a parent cycle instead of looping', () => {
    const a = tag('t-a', 'Alpha', 't-b')
    const b = tag('t-b', 'Beta', 't-a')
    expect(findVisibleNameDuplicates([a, b], 'Alpha')[0].path).toEqual(['Beta', 'Alpha'])
  })
})

describe('normalizeTagName', () => {
  it('is the stored form, lower-cased: format characters stripped, edges trimmed', () => {
    expect(normalizeTagName(' ​Foo⁠Bar ')).toBe('foobar')
  })
})
