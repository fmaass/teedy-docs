import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { consumeKeyPress as consume } from './consumeKeyPress'

describe('consumeKeyPress', () => {
  const field = document.createElement('input')
  const onKeyup = vi.fn()
  let owner: AbortController
  const consumeKeyPress = (event: KeyboardEvent) => consume(event, owner.signal)
  field.addEventListener('keyup', (event) => onKeyup(event.code))
  const press = (code: string, init = {}) => new KeyboardEvent('keydown', { code, bubbles: true, ...init })
  const release = (code: string) => field.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }))
  const contextMenuAllowed = () =>
    field.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))

  beforeEach(() => {
    vi.useFakeTimers()
    owner = new AbortController()
    onKeyup.mockReset()
    document.body.append(field)
  })
  afterEach(() => {
    vi.runAllTimers()
    owner.abort()
    vi.useRealTimers()
  })

  it('takes the release of that key only, and only once', () => {
    consumeKeyPress(press('Enter'))
    release('ShiftLeft')
    release('Enter')
    vi.runAllTimers()
    release('Enter')
    expect(onKeyup.mock.calls).toEqual([['ShiftLeft'], ['Enter']])
  })

  it('takes the request for the menu of the browser that follows the release', () => {
    consumeKeyPress(press('ContextMenu'))
    release('ContextMenu')
    expect(contextMenuAllowed()).toBe(false)
    vi.runAllTimers()
    expect(contextMenuAllowed()).toBe(true)
  })

  it('ends with the next press of that key when the release never came', () => {
    consumeKeyPress(press('Enter'))
    const next = press('Enter', { cancelable: true })
    field.dispatchEvent(next)
    expect(next.defaultPrevented).toBe(false)
    release('Enter')
    expect(onKeyup).toHaveBeenCalledWith('Enter')
  })

  it('lets every other key through, and goes on', () => {
    const onKeydown = vi.fn()
    field.addEventListener('keydown', onKeydown)
    consumeKeyPress(press('Enter'))
    const others = [press('ShiftLeft', { cancelable: true }), press('ContextMenu', { cancelable: true })]
    others.forEach((event) => field.dispatchEvent(event))
    expect(onKeydown.mock.calls.flat()).toEqual(others)
    expect(others.map((event) => event.defaultPrevented)).toEqual([false, false])
    expect(contextMenuAllowed()).toBe(true)

    field.dispatchEvent(press('Enter', { repeat: true }))
    release('Enter')
    expect(onKeydown).toHaveBeenCalledTimes(2)
    expect(onKeyup).not.toHaveBeenCalled()
  })

  it('takes the repeats of a held key, and nothing after its release', () => {
    const onKeydown = vi.fn()
    field.addEventListener('keydown', onKeydown)
    const held = () => press('Enter', { repeat: true, cancelable: true })
    consumeKeyPress(press('Enter'))
    for (const event of [held(), held()]) {
      field.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    }
    expect(onKeydown).not.toHaveBeenCalled()
    release('Enter')
    expect(onKeyup).not.toHaveBeenCalled()
    vi.runAllTimers()
    field.dispatchEvent(held())
    expect(onKeydown).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a pointer press', () => field.dispatchEvent(new Event('pointerdown', { bubbles: true }))],
    ['the window losing the focus', () => window.dispatchEvent(new FocusEvent('blur'))],
  ])('does not end with %s', (_name, happen) => {
    consumeKeyPress(press('Enter'))
    happen()
    const held = press('Enter', { repeat: true, cancelable: true })
    field.dispatchEvent(held)
    expect(held.defaultPrevented).toBe(true)
  })

  it('leaves a right-click alone when the release of the Menu key never came', () => {
    consumeKeyPress(press('ContextMenu'))
    field.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(contextMenuAllowed()).toBe(true)
  })
})
