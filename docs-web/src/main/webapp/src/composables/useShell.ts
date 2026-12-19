import { computed, onBeforeMount, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { destination } from '../constants/navigation'
import { useAppInfo } from './useAppInfo'
import { useBrand } from './useThemeBranding'

// What every application shell needs, whatever it looks like. Markup and styles stay with the shells,
// so that one can be redesigned without the other noticing.

/** Whether the navigation is a drawer, and whether that drawer is open. */
export function useShellViewport() {
  const isMobile = ref(false)
  const drawerOpen = ref(false)
  let mql: MediaQueryList

  function updateMobile(e: MediaQueryListEvent | MediaQueryList) {
    isMobile.value = e.matches
    if (!e.matches) drawerOpen.value = false
  }

  onMounted(() => {
    mql = window.matchMedia('(max-width: 1024px)')
    isMobile.value = mql.matches
    mql.addEventListener('change', updateMobile)
  })

  onUnmounted(() => {
    mql?.removeEventListener('change', updateMobile)
  })

  return { isMobile, drawerOpen }
}

/**
 * The instance brand. Served from the SHARED theme query, so this costs no extra request and nothing
 * is awaited before mount — the brand shows the product fallback for a frame and then swaps in the
 * configured name.
 */
export function useShellBrand() {
  const { brandName, brandLogoUrl } = useBrand()
  // A logo that fails to decode (a corrupt upload, a file removed underneath us) must degrade to the
  // text brand rather than leave a broken-image glyph in the most visible spot on screen. Reset
  // whenever the URL changes, so a REPLACEMENT upload gets a fresh chance to load.
  const logoBroken = ref(false)
  watch(brandLogoUrl, () => {
    logoBroken.value = false
  })
  return { brandDestination: destination('documents'), brandName, brandLogoUrl, logoBroken }
}

/** What the navigation panel shows for the current route, and what its footer links to. */
export function useShellNavigation() {
  const route = useRoute()
  const { t } = useI18n()

  const modeOptions = computed<Array<{ label: string; value: 'and' | 'or' }>>(() => [
    { label: t('ui.mode_and'), value: 'and' },
    { label: t('ui.mode_or'), value: 'or' },
  ])

  // Configurable footer/imprint links (public chrome). Empty by default so the footer
  // renders today's exact chrome (nothing) when none are configured.
  const { data: appInfo } = useAppInfo()
  const footerLinks = computed(() => appInfo.value?.footer_links ?? [])
  // #62: running app version, shown as a muted label directly above the two
  // footer nav links (Manage Tags / Settings) in the settings/tag sidebar.
  const appVersion = computed(() => appInfo.value?.current_version ?? null)

  const isAdminContext = computed(() =>
    route.path.startsWith('/settings') || route.path.startsWith('/tag'),
  )

  // The two links pinned to the bottom of the panel and of the drawer. Tags takes its longer wording
  // here, where no heading around it says what the link opens.
  const footerNavItems = computed(() => {
    const tags = destination('tags')
    const settings = destination('settings-hub')
    // "page" is the screen itself, "true" the section it belongs to: on a settings page the panel above
    // already names the exact page.
    const current = (own: string, inSection: boolean) =>
      route.name === own ? 'page' : inSection ? 'true' : undefined
    return [
      {
        ...tags,
        label: t(tags.actionLabelKey ?? tags.labelKey),
        active: route.path.startsWith('/tag'),
        current: current('tags', route.name === 'tag-edit'),
      },
      {
        ...settings,
        label: t(settings.labelKey),
        active: route.path.startsWith('/settings'),
        current: current('settings-hub', String(route.name).startsWith('settings-')),
      },
    ] as const
  })

  return { modeOptions, footerLinks, appVersion, isAdminContext, footerNavItems }
}

/**
 * A plain `#main-content` link would be read as a route by the hash router and leave the screen, so
 * the skip link moves the focus itself and the address never changes.
 */
export function useSkipLink() {
  const mainEl = ref<HTMLElement | null>(null)
  function skipToContent() {
    mainEl.value?.focus()
  }
  return { mainEl, skipToContent }
}

/**
 * Marks the document while the new shell is on screen. Styles that differ between the shells start from
 * this class and not from the shell's own element, because menus and dialogs are drawn outside of it.
 */
export function useNewShellMark() {
  const { classList } = document.documentElement
  onBeforeMount(() => classList.add('new-shell'))
  onUnmounted(() => classList.remove('new-shell'))
}
