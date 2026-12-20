import { computed, nextTick, onUnmounted, ref, watch, type Ref } from 'vue'
import { useRoute, type RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { destination, type NavKey } from '../constants/navigation'
import { useTagFilterStore } from '../stores/tagFilter'

/** The whole navigation beside the screen, only its icons, or a bar at the bottom. */
export type ShellMode = 'panel' | 'rail' | 'bar'

/**
 * Which navigation the window has room for, and whether the drawer with the whole of it is open. The old
 * shell has another limit of its own, in `useShellViewport`.
 */
export function useNewShellViewport() {
  // Zoom and scaled displays give widths between two pixels, so the limit is just below the next mode.
  const phone = window.matchMedia('(max-width: 639.98px)')
  const narrow = window.matchMedia('(max-width: 1023.98px)')
  const read = (): ShellMode => (phone.matches ? 'bar' : narrow.matches ? 'rail' : 'panel')
  const mode = ref(read())
  const drawerOpen = ref(false)

  function update() {
    mode.value = read()
    if (mode.value === 'panel') drawerOpen.value = false
  }
  for (const query of [phone, narrow]) query.addEventListener('change', update)
  onUnmounted(() => {
    for (const query of [phone, narrow]) query.removeEventListener('change', update)
  })

  return { mode, drawerOpen }
}

export interface ShellPlace {
  control: NavKey
  icon: string
  label: string
  to: RouteLocationRaw
  /** "page" is the screen itself, "true" the section it belongs to. */
  current: 'page' | 'true' | undefined
}

/** The main places of the new shell, for the panel, the rail and the bar alike. */
export function useShellPlaces() {
  const route = useRoute()
  const { t } = useI18n()
  const tf = useTagFilterStore()

  // What is open and what is marked comes from the route alone, so that a direct visit, the back button
  // and a click end with the same panel. Names and not paths: an unknown address such as /tagged only
  // looks like a section.
  const routeName = computed(() => String(route.name ?? ''))
  const inSettings = computed(() => routeName.value.startsWith('settings-'))
  const inTags = computed(() => ['tags', 'tag-edit'].includes(routeName.value))
  const inDocument = computed(() => /^document-(add|edit|view)/.test(routeName.value))

  function current(own: string, inSection = false): ShellPlace['current'] {
    return routeName.value === own ? 'page' : inSection ? 'true' : undefined
  }

  function place(key: NavKey, inSection = false, to?: RouteLocationRaw): ShellPlace {
    const { icon, labelKey, actionLabelKey, routeName: own } = destination(key)
    return {
      control: key,
      icon,
      label: t(actionLabelKey ?? labelKey),
      to: to ?? { name: own },
      current: current(own, inSection),
    }
  }

  const places = computed(() => ({
    // With the filter that was set, so that a look at the settings does not cost it. The brand leads to the
    // unfiltered list.
    documents: place('documents', inDocument.value, tf.listAsLeft()),
    tags: place('tags', inTags.value),
    trash: place('document-trash'),
    history: place('history'),
    settings: place('settings-hub', inSettings.value),
  }))

  return { places, current, inSettings, inTags }
}

const DRAWER = '.mobile-panel-drawer'
const control = (key: string) => document.querySelector<HTMLElement>(`[data-control="${key}"]`)

/** The button that opens the whole navigation, where the window has no room for it. */
export const focusMenuControl = () => control('menu')?.focus()

/**
 * A change of the width exchanges the navigation, and the focus would be lost with the control that had it.
 * It moves to the control that has taken its place, or else to the screen.
 */
export function useFocusAcrossModes(
  mode: Ref<ShellMode>,
  shell: Readonly<Ref<HTMLElement | null>>,
  main: Readonly<Ref<HTMLElement | null>>,
) {
  watch(mode, async () => {
    const left = document.activeElement
    if (!(left instanceof HTMLElement) || main.value?.contains(left)) return
    if (!shell.value?.contains(left) && !left.closest(DRAWER)) return
    const key = left.closest<HTMLElement>('[data-control]')?.dataset.control
    await nextTick()
    // Still there, or taken by something that opened with the change.
    if (document.activeElement && document.activeElement !== document.body) return
    // The navigation itself moves between the panel and the drawer, and loses the focus on the way.
    const successor = left.isConnected ? left : key ? control(key) : null
    ;(successor ?? main.value)?.focus()
  })
}
