import { describe, it, expect, vi } from 'vitest'
import { loadDocument } from './loadDocument'

describe('loadDocument', () => {
  it('rewrites the current history entry and asks the browser for a real load', () => {
    // jsdom cannot load documents; it reports the attempt on the console instead.
    const notImplemented = vi.spyOn(console, 'error').mockImplementation(() => {})
    window.location.hash = '#/document'
    const entries = window.history.length

    loadDocument('#/login?local=1')

    expect(window.location.hash).toBe('#/login?local=1')
    expect(window.history.length, 'no extra entry to go Back to').toBe(entries)
    expect(String(notImplemented.mock.calls[0]?.[0])).toContain('navigation')
    notImplemented.mockRestore()
  })
})
