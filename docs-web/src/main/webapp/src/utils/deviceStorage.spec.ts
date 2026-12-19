import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readDeviceSetting, removeDeviceSetting, writeDeviceSetting } from './deviceStorage'

describe('deviceStorage', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('reads, writes and removes the key it is given', () => {
    expect(readDeviceSetting('a')).toBeNull()
    expect(writeDeviceSetting('a', '')).toBe(true)
    // An empty value is a stored one and not the absence of a value.
    expect(readDeviceSetting('a')).toBe('')
    expect(localStorage.getItem('a')).toBe('')
    expect(removeDeviceSetting('a')).toBe(true)
    expect(localStorage.getItem('a')).toBeNull()
  })

  it.each(['getItem', 'setItem', 'removeItem'] as const)('survives a throwing %s', (method) => {
    vi.spyOn(localStorage, method).mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(readDeviceSetting('a')).toBeNull()
    expect(writeDeviceSetting('a', '1')).toBe(method !== 'setItem')
    expect(removeDeviceSetting('a')).toBe(method !== 'removeItem')
  })

  it('survives a localStorage property that throws by itself', () => {
    vi.spyOn(globalThis, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(readDeviceSetting('a')).toBeNull()
    expect(writeDeviceSetting('a', '1')).toBe(false)
    expect(removeDeviceSetting('a')).toBe(false)
  })
})
