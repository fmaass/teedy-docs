import { inject, onScopeDispose, provide, type InjectionKey } from 'vue'

const Owner: InjectionKey<AbortSignal> = Symbol('key-press-owner')

function endOfScope() {
  const scope = new AbortController()
  onScopeDispose(() => scope.abort())
  return scope.signal
}

/**
 * For the view around the menus: a key press consumed in one of them is watched until the view goes. The
 * menu, or the file it belongs to, can be gone while the key is still held down.
 */
export function provideKeyPressOwner() {
  provide(Owner, endOfScope())
}

/** consumeKeyPress for a component. Without a view around it, the component itself is the owner. */
export function useConsumeKeyPress() {
  const owner = inject(Owner, endOfScope, true)
  return (press: KeyboardEvent) => consumeKeyPress(press, owner)
}

/**
 * Keeps the rest of a key press away from whatever the press has just opened or focused.
 *
 * The focus has moved by then. A key that is held down repeats, and would press the button that has the
 * focus in a confirmation. The release would reach a field that takes Enter as "done". Windows also asks
 * for the browser's own menu only after the release of the Menu key.
 */
export function consumeKeyPress(press: KeyboardEvent, owner?: AbortSignal) {
  const listeners = new AbortController()
  const options = { capture: true, signal: listeners.signal }
  const consume = (event: Event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  window.addEventListener(
    'keyup',
    (event) => {
      if (event.code !== press.code) return
      consume(event)
      setTimeout(() => listeners.abort())
    },
    options,
  )
  // Only for the keys that ask for that menu. Another one may be pressed while this one is held.
  if (press.code === 'ContextMenu' || press.code === 'F10') {
    window.addEventListener('contextmenu', consume, options)
    // A right-click asks for it too.
    window.addEventListener('pointerdown', () => window.removeEventListener('contextmenu', consume, options), options)
  }
  // The release is not seen when another window has the focus by then, such as a file chooser. The next
  // press of the key is then a new one, and counts. Nothing else ends this one: a click, another key or a
  // visit to another window does not tell that the key is up.
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.code !== press.code) return
      if (event.repeat) consume(event)
      else listeners.abort()
    },
    options,
  )
  owner?.addEventListener('abort', () => listeners.abort(), { signal: listeners.signal })
}
