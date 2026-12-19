/**
 * Preferences kept in this browser. With site data blocked, merely reading `window.localStorage`
 * throws, so every access goes through here: a preference that cannot be read counts as never set,
 * and one that cannot be written lasts as long as the page does.
 */
export function readDeviceSetting(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Returns whether the value was stored. */
export function writeDeviceSetting(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

/** Returns whether the key is gone. */
export function removeDeviceSetting(key: string): boolean {
  try {
    localStorage.removeItem(key)
    return true
  } catch {
    return false
  }
}
