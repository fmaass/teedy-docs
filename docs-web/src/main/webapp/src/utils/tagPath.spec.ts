import { describe, it, expect } from 'vitest'
import { tagPath } from './tagPath'

const tag = (id: string, name: string, parent: string | null) => ({ id, name, color: '#000000', parent })

describe('tagPath (TEEDY-125)', () => {
  const tags = [
    tag('personal', 'Personal', null),
    tag('business', 'Business', null),
    tag('p2024', '2024', 'personal'),
    tag('b2024', '2024', 'business'),
    tag('q1', 'Q1', 'b2024'),
  ]

  it('names a root tag by itself', () => {
    expect(tagPath(tags, 'personal')).toBe('Personal')
  })

  it('tells two tags of one name apart by their ancestors, nearest last', () => {
    expect(tagPath(tags, 'p2024')).toBe('Personal/2024')
    expect(tagPath(tags, 'b2024')).toBe('Business/2024')
    expect(tagPath(tags, 'q1')).toBe('Business/2024/Q1')
  })

  it('stops at a parent the list does not hold', () => {
    expect(tagPath([tag('x', 'Orphan', 'hidden')], 'x')).toBe('Orphan')
  })

  it('stops on a parent cycle instead of looping', () => {
    expect(tagPath([tag('a', 'A', 'b'), tag('b', 'B', 'a')], 'a')).toBe('B/A')
  })

  it('answers nothing for an unknown tag', () => {
    expect(tagPath(tags, 'missing')).toBe('')
  })
})
