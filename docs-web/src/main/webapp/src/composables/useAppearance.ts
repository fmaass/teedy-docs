import { computed, onScopeDispose, ref, watch } from 'vue'
import api from '../api/client'
import { useAuthStore } from '../stores/auth'
import { readDeviceSetting, removeDeviceSetting, writeDeviceSetting } from '../utils/deviceStorage'

export type Appearance = 'light' | 'dark' | 'system'

const DEVICE_KEY = 'teedy-dark-mode'
const DARK_CLASS = 'dark-mode'

// One after the other: two requests under way at once can arrive in the wrong order, and the account
// would keep the earlier choice. Null when nothing is under way.
let saving: Promise<unknown> | null = null

/**
 * Null when every choice has reached the account. Otherwise it resolves once the rest has, or after
 * `limit` milliseconds, because a request that hangs must not keep anybody signed in.
 */
export function appearanceSaved(limit: number): Promise<void> | null {
  if (!saving) return null
  return new Promise((resolve) => {
    const timeout = setTimeout(resolve, limit)
    void (async () => {
      while (saving) await saving
      clearTimeout(timeout)
      resolve()
    })()
  })
}

/**
 * Light, dark or whatever the operating system shows. The choice made on this device comes first, then
 * the one stored for the account; without either the system decides, also when it changes meanwhile.
 *
 * Only the new shell uses this. The other screens know two states and start light, so the page is handed
 * back in that state when the shell goes.
 */
export function useAppearance() {
  const auth = useAuthStore()
  const device = ref(readDeviceSetting(DEVICE_KEY))
  const system = window.matchMedia('(prefers-color-scheme: dark)')
  const systemIsDark = ref(system.matches)

  const chosenDark = computed<boolean | null>(() =>
    device.value === null ? (auth.user?.dark_mode ?? null) : device.value === 'true',
  )
  const appearance = computed<Appearance>(() =>
    chosenDark.value === null ? 'system' : chosenDark.value ? 'dark' : 'light',
  )

  const show = (dark: boolean) => document.documentElement.classList.toggle(DARK_CLASS, dark)
  watch(
    [chosenDark, systemIsDark],
    () => {
      // Signing out has already put the device's own appearance back.
      if (!auth.isAnonymous) show(chosenDark.value ?? systemIsDark.value)
    },
    { immediate: true, flush: 'sync' },
  )

  const onSystemChange = (event: { matches: boolean }) => {
    systemIsDark.value = event.matches
  }
  system.addEventListener('change', onSystemChange)
  onScopeDispose(() => {
    system.removeEventListener('change', onSystemChange)
    show(chosenDark.value ?? false)
  })

  /** Resolves to false when the choice holds here but could not be stored for the account. */
  async function choose(next: Appearance): Promise<boolean> {
    const dark = next === 'system' ? undefined : next === 'dark'
    if (dark === undefined) removeDeviceSetting(DEVICE_KEY)
    else writeDeviceSetting(DEVICE_KEY, String(dark))
    device.value = dark === undefined ? null : String(dark)

    // The server refuses changes to the guest account, which belongs to everybody who uses it.
    if (!auth.user || auth.isAnonymous || auth.username === 'guest') return true
    auth.user.dark_mode = dark
    const account = auth.username
    const request = (saving ?? Promise.resolve()).then(async () => {
      // The session can end while this waits for its turn, and the next one may be somebody else's.
      if (auth.username !== account) return
      // An empty value clears the stored one.
      await api.post('/user', new URLSearchParams({ dark_mode: String(dark ?? '') }))
    })
    const settled: Promise<unknown> = request
      .catch(() => undefined)
      .then(() => {
        if (saving === settled) saving = null
      })
    saving = settled
    try {
      await request
      return true
    } catch (e) {
      console.warn('Failed to store the appearance for the account', e)
      return false
    }
  }

  return { appearance, choose }
}
