import { inject, provide, type InjectionKey } from 'vue'

interface SurroundingShell {
  openAbout: () => void
}

const SHELL: InjectionKey<SurroundingShell> = Symbol('the new shell')

/** Called by the new shell for everything inside it. */
export function provideSurroundingShell(shell: SurroundingShell): void {
  provide(SHELL, shell)
}

/**
 * For a screen both shells show and that differs between them: what the new shell offers it, or undefined
 * in the old one. Not read from the stored choice, which another tab may have changed since this one loaded.
 */
export function useSurroundingShell(): SurroundingShell | undefined {
  return inject(SHELL, undefined)
}
