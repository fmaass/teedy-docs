import { describe, it, expect, vi } from 'vitest'
import { loadDocument } from './loadDocument'

// Vitest puts the JSDOM instance of the test on the global object, without a type.
declare const jsdom: { virtualConsole: Record<'on' | 'off', (event: 'jsdomError', listener: (e: Error) => void) => void> }

describe('loadDocument', () => {
  it('rewrites the current history entry and asks the browser for a real load', () => {
    // jsdom cannot load documents; it reports the attempt as an error of its own instead.
    const notImplemented = vi.fn<(e: Error) => void>()
    jsdom.virtualConsole.on('jsdomError', notImplemented)
    window.location.hash = '#/document'
    const entries = window.history.length

    loadDocument('#/login?local=1')

    expect(window.location.hash).toBe('#/login?local=1')
    expect(window.history.length, 'no extra entry to go Back to').toBe(entries)
    expect(notImplemented.mock.calls.map(([e]) => e.message)).toEqual([expect.stringContaining('navigation')])
    jsdom.virtualConsole.off('jsdomError', notImplemented)
  })
})
