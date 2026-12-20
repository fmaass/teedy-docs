import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pageShell, readShell, storeShell } from './shellPreference'

const KEY = 'teedy-shell'

beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

describe('readShell', () => {
  it('is the old shell while nothing is stored', () => {
    expect(readShell()).toBe('old')
  })

  it.each(['old', 'New', 'NEW', ' new', 'new ', '"new"', 'newer', '', 'true', 'null'])(
    'is the old shell for the stored value %j',
    (value) => {
      localStorage.setItem(KEY, value)
      expect(readShell()).toBe('old')
    },
  )

  it('is the new shell for exactly "new"', () => {
    localStorage.setItem(KEY, 'new')
    expect(readShell()).toBe('new')
  })

  it('is the old shell when the value cannot be read', () => {
    localStorage.setItem(KEY, 'new')
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(readShell()).toBe('old')
  })
})

describe('pageShell', () => {
  it.each([
    ['old', 'new'],
    ['new', 'old'],
  ] as const)('stays %s when %s is stored later', (loaded, later) => {
    storeShell(loaded)
    expect(pageShell()).toBe(loaded)
    storeShell(later)
    expect(readShell()).toBe(later)
    expect(pageShell()).toBe(loaded)
  })
})

describe('storeShell', () => {
  it('stores the new shell and removes the key for the old one', () => {
    expect(storeShell('new')).toBe(true)
    expect(localStorage.getItem(KEY)).toBe('new')
    expect(storeShell('old')).toBe(true)
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('reports a write that throws', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(storeShell('new')).toBe(false)
    expect(readShell()).toBe('old')
  })

  it('reports a write that is silently dropped', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {})
    expect(storeShell('new')).toBe(false)
  })

  it.each([
    ['throws', () => { throw new DOMException('denied', 'SecurityError') }],
    ['is silently dropped', () => {}],
  ])('reports a removal that %s', (_, removeItem) => {
    localStorage.setItem(KEY, 'new')
    vi.spyOn(localStorage, 'removeItem').mockImplementation(removeItem)
    expect(storeShell('old')).toBe(false)
    expect(readShell()).toBe('new')
  })
})
