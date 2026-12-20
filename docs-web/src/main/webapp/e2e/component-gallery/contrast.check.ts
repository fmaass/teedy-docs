import { describe, expect, it } from 'vitest'
import { judgeContrast, notMeasured, type TextContrast } from './contrast'

const text = (ratio: number, matches: string[], example = 'Tree / filtering'): TextContrast => ({
  example,
  text: 'Car',
  ratio,
  element: 'span.tag-name',
  matches,
})
const faded = { example: 'Tree / filtering', selector: '.faded', measured: 3.1 }

describe('judgeContrast', () => {
  it('accepts readable text, and unreadable text an exception names', () => {
    expect(judgeContrast([text(4.5, []), text(3.1, ['.faded'])], [faded])).toEqual([])
  })

  it('reports unreadable text no exception matches', () => {
    expect(judgeContrast([text(4.49, [])], [])).toHaveLength(1)
  })

  it('does not carry an exception over to another example', () => {
    expect(judgeContrast([text(3.1, ['.faded']), text(3.1, ['.faded'], 'Tree / facets')], [faded])).toHaveLength(1)
  })

  it('reports an exception whose selector also matches readable text', () => {
    expect(judgeContrast([text(3.1, ['.faded']), text(9, ['.faded'])], [faded])).toEqual([
      expect.stringContaining('also matches 9'),
    ])
  })

  it('reports matched text with another ratio, worse or better', () => {
    for (const ratio of [2.9, 3.4]) {
      expect(judgeContrast([text(3.1, ['.faded']), text(ratio, ['.faded'])], [faded]).join()).toContain(
        `also matches ${ratio}`,
      )
    }
  })

  it('reports an exception once its text is readable or gone', () => {
    expect(judgeContrast([text(7, ['.faded'])], [faded])).toHaveLength(1)
    expect(judgeContrast([], [faded])).toEqual([expect.stringContaining('exception without a text')])
  })

  it('does not let a ratio just above the minimum pass as the accepted one', () => {
    expect(judgeContrast([text(4.5, ['.faded'])], [{ ...faded, measured: 4.46 }])).toHaveLength(1)
  })
})

describe('notMeasured', () => {
  const tree = { example: 'Tree / filtering', selector: '.count' }

  it('accepts a listed text, whatever its contrast', () => {
    expect(notMeasured([text(1.2, []), text(9, ['.name', '.count'])], [tree])).toEqual([])
  })

  it('names a listed text that is only in another example, or not matched at all', () => {
    expect(notMeasured([text(9, ['.count'], 'Tree / facets'), text(9, ['.name'])], [tree])).toEqual([
      'Tree / filtering ".count"',
    ])
  })
})
