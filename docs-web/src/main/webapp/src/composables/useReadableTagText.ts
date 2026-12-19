import { inject, provide, type InjectionKey } from 'vue'
import { readableTextOn } from '../utils/contrast'

const READABLE: InjectionKey<boolean> = Symbol('readable tag text')

/** Called by the new shell for everything inside it, menus and dialogs included. */
export function provideReadableTagText(): void {
  provide(READABLE, true)
}

/**
 * The text colour for something painted in a tag's own colour. Undefined in the old shell and on the
 * public pages, which keep the colour they have always used, and for a value that is no colour.
 */
export function useReadableTagText(): (background: string) => string | undefined {
  const readable = inject(READABLE, false)
  return (background) => (readable ? (readableTextOn(background) ?? undefined) : undefined)
}
