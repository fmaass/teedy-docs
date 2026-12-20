import { readDeviceSetting, removeDeviceSetting, writeDeviceSetting } from './utils/deviceStorage'

/**
 * Which application shell this browser shows. Kept in the browser and never sent to the server, so
 * trying the new one changes nothing for the account elsewhere.
 */
export type ShellName = 'old' | 'new'

export const SHELL_STORAGE_KEY = 'teedy-shell'

/** Only the exact value opts in: anything else, and anything unreadable, is the shell everybody has. */
export function readShell(): ShellName {
  return readDeviceSetting(SHELL_STORAGE_KEY) === 'new' ? 'new' : 'old'
}

let shellOfThisPage: ShellName | undefined

/**
 * The shell this page shows, from the moment it was loaded until it is replaced by another one. Everything
 * that differs between the shells has to ask here and not for the stored choice, which another tab may
 * change at any time.
 */
export function pageShell(): ShellName {
  return (shellOfThisPage ??= readShell())
}

/** For tests, where one module lives through many pages. */
export function forgetPageShell(): void {
  shellOfThisPage = undefined
}

/**
 * Returns whether the next document will show `shell`. Read back instead of trusting the write,
 * because the caller is about to throw this document away on the strength of it.
 */
export function storeShell(shell: ShellName): boolean {
  const stored =
    shell === 'new' ? writeDeviceSetting(SHELL_STORAGE_KEY, 'new') : removeDeviceSetting(SHELL_STORAGE_KEY)
  return stored && readShell() === shell
}
