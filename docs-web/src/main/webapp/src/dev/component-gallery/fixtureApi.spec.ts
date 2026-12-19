import { describe, expect, it } from 'vitest'
import { answerFixture } from './fixtureApi'
import { refusedDocumentId, tags } from './fixtures'

describe('fixture API', () => {
  it('answers a known call, with or without a query', () => {
    expect(JSON.parse(answerFixture('GET', '/tag/list')!.body).tags).toHaveLength(tags.length)
    expect(answerFixture('GET', '/file/any/data?size=thumb')).toMatchObject({ status: 200, type: 'image/svg+xml' })
  })

  it('has no answer for a call the gallery does not make', () => {
    expect(answerFixture('GET', '/document/list')).toBeNull()
    expect(answerFixture('GET', '/tag/list/other')).toBeNull()
    expect(answerFixture('GET', '/')).toBeNull()
  })

  it('keeps the methods of one path apart', () => {
    expect(answerFixture('DELETE', '/tag/list')).toBeNull()
  })

  it('refuses the one change an example needs refused', () => {
    expect(answerFixture('PUT', `/favorite/${refusedDocumentId}`)?.status).toBe(500)
    expect(answerFixture('PUT', '/favorite/other')?.status).toBe(200)
  })
})
