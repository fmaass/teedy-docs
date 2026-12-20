import { describe, it, expect, beforeEach, vi } from 'vitest'

// The functions under test build the request; only the transport is replaced.
const clientMock = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('./client', () => ({ default: clientMock }))

import { createDocumentType, deleteDocumentType, documentsUsingType, listDocumentTypes, updateDocumentType } from './documentType'

const sent = (mock: typeof clientMock.put) => {
  const [url, body] = mock.mock.calls[0]
  return [url, [...(body as URLSearchParams).entries()]]
}

describe('document type api module', () => {
  beforeEach(() => {
    for (const fn of Object.values(clientMock)) fn.mockReset().mockResolvedValue({ data: {} })
  })

  it('lists the types', async () => {
    await listDocumentTypes()
    expect(clientMock.get).toHaveBeenCalledWith('/documenttype')
  })

  it('creates a type with its fields in order, the required ones named once more', async () => {
    await createDocumentType({
      name: 'Invoice',
      icon: 'emoji:🧾',
      metadata: [{ id: 'due', required: false }, { id: 'amount', required: true }],
    })
    expect(sent(clientMock.put)).toEqual([
      '/documenttype',
      [['name', 'Invoice'], ['icon', 'emoji:🧾'], ['metadata_id', 'due'], ['metadata_id', 'amount'], ['required_metadata_id', 'amount']],
    ])
  })

  it('creates a type without icon and fields by leaving both out', async () => {
    await createDocumentType({ name: 'Letter', icon: null, metadata: [] })
    expect(sent(clientMock.put)).toEqual(['/documenttype', [['name', 'Letter']]])
  })

  it('on an update clears what is gone, because a missing parameter would keep it', async () => {
    await updateDocumentType('t-1', { name: 'Letter', icon: null, metadata: [] })
    expect(sent(clientMock.post)).toEqual(['/documenttype/t-1', [['name', 'Letter'], ['icon', ''], ['metadata_id', '']]])
  })

  it('updates a type with everything it has', async () => {
    await updateDocumentType('t-1', { name: 'Invoice', icon: 'set:i1', metadata: [{ id: 'a', required: true }] })
    expect(sent(clientMock.post)).toEqual([
      '/documenttype/t-1',
      [['name', 'Invoice'], ['icon', 'set:i1'], ['metadata_id', 'a'], ['required_metadata_id', 'a']],
    ])
  })

  it('deletes a type', async () => {
    await deleteDocumentType('t-1')
    expect(clientMock.delete).toHaveBeenCalledWith('/documenttype/t-1')
  })

  it.each([
    ['a refusal with its count', { type: 'DocumentTypeInUse', count: 3, message: 'used by 3' }, 3],
    ['another refusal', { type: 'NotFound', count: 3 }, undefined],
    // The number in the message is for people; only the field counts.
    ['the refusal without a count', { type: 'DocumentTypeInUse', message: 'The document type is used by 3 document(s)' }, undefined],
    ['a count that is no number', { type: 'DocumentTypeInUse', count: '3' }, undefined],
  ])('reads the number of documents from %s', (_case, data, expected) => {
    expect(documentsUsingType({ response: { status: 400, data } })).toBe(expected)
  })

  it('reads no number from a failure without an answer', () => {
    expect(documentsUsingType(new Error('network'))).toBeUndefined()
    expect(documentsUsingType(undefined)).toBeUndefined()
  })
})
