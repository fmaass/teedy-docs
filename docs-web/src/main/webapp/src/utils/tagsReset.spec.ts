import { describe, it, expect } from 'vitest'
import { tagsToSend } from './tagsReset'

describe('tagsToSend', () => {
  it.each([
    ['an untouched empty selection', [], [], ['auto']],
    ['an untouched selection', ['a', 'b'], ['a', 'b'], ['a', 'b', 'auto']],
    ['the same tags in another order', ['b', 'a'], ['a', 'b'], ['a', 'b']],
  ])('%s is not sent', (_, chosen, known, current) => {
    expect(tagsToSend(chosen, known, current)).toBeNull()
  })

  it.each([
    ['an added tag', ['a', 'b'], ['a'], ['a'], ['a', 'b']],
    ['a removed tag', ['a'], ['a', 'b'], ['a', 'b'], ['a']],
    ['the last tag removed', [], ['a'], ['a'], []],
    ['an added tag next to one the server assigned', ['a'], [], ['auto'], ['auto', 'a']],
    ['the last tag removed next to one the server assigned', [], ['a'], ['a', 'auto'], ['auto']],
    ['an added tag the document has meanwhile', ['a'], [], ['a'], ['a']],
    ['an added tag while a known one was removed elsewhere', ['a', 'b'], ['a'], [], ['b']],
  ])('%s', (_, chosen, known, current, expected) => {
    expect(tagsToSend(chosen, known, current)).toEqual(expected)
  })
})
