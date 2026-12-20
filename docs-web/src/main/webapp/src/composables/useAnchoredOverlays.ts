import { getCurrentInstance, onUnmounted, watch, type ComponentInternalInstance, type Ref, type VNode } from 'vue'

/**
 * What PrimeVue's lists, calendars, menus and popovers have in common. Each has its own name for the panel it
 * has drawn and for being open; a popover and a menu stand at a target, the others at themselves.
 */
interface Anchored {
  alignOverlay?: () => void
  overlayVisible?: boolean
  visible?: boolean
  overlay?: HTMLElement | null
  container?: HTMLElement | null
  picker?: HTMLElement | null
  target?: Element | null
  $el?: Element | null
}

/**
 * To be called before a panel is placed anew. PrimeVue measures it first, and has to find it as it was on
 * opening and not squeezed between its old place and the edge of the new window, where its text needs more
 * lines: a panel above its field would stand too high by those.
 */
export function forgetPlace(panel: HTMLElement) {
  panel.style.insetInlineStart = panel.style.insetInlineEnd = ''
}

/** Says whether the component has taken care of everything that is open in it. */
function align(instance: ComponentInternalInstance): boolean {
  // A component that sizes the overlay of another one says so by exposing the same method.
  if (instance.exposed?.alignOverlay) {
    instance.exposed.alignOverlay()
    return true
  }
  const it = instance.proxy as Anchored | null
  if (typeof it?.alignOverlay !== 'function') return false
  const panel = it.overlay ?? it.container ?? it.picker
  if (!(it.overlayVisible ?? it.visible) || !panel) return false
  // Without a box on screen there is no place to go to, and PrimeVue would take the corner of the page.
  if (!(it.target ?? it.$el)?.getClientRects().length) return false
  forgetPlace(panel)
  // A calendar also writes the width it has at that moment into its own style, so it would keep the old one.
  if (instance.type.name === 'DatePicker') panel.style.width = panel.style.minWidth = ''
  it.alignOverlay()
  return false
}

/** From the outside in: what is open inside a popover moves with it. */
function alignWithin(vnode: VNode) {
  const instance = vnode.component
  if (instance) {
    if (!align(instance) && instance.subTree) alignWithin(instance.subTree)
  } else if (Array.isArray(vnode.children)) {
    for (const child of vnode.children) if (child && typeof child === 'object') alignWithin(child as VNode)
  }
}

/** PrimeVue puts every panel into the body and writes its place into its style. Nothing else there has one. */
const isAnythingPlaced = () =>
  Array.from(document.body.children).some(
    (el) => el instanceof HTMLElement && (el.style.insetInlineStart || el.style.insetInlineEnd),
  )

/**
 * A tooltip belongs to a directive, whose state is private. But it goes away when the pointer leaves it, at
 * once and whatever has opened it, and that is also what PrimeVue does with it when the window of a device
 * without a touch screen changes.
 */
function closeTooltips() {
  document.querySelectorAll('.p-tooltip').forEach((tooltip) => tooltip.dispatchEvent(new MouseEvent('mouseleave')))
}

// A scrollbar that comes with more content is not a change of the layout.
const WITHOUT_SCROLLBAR = { box: 'border-box' } as const

/**
 * Keeps everything that is open on the field or button it belongs to while the layout changes. Only tooltips
 * are closed.
 *
 * PrimeVue closes all of it when the window changes, but not on a touch screen. There it leaves it where it
 * was, or at most places it anew when the window turns from upright to lying.
 * The window's own event would be too early to correct that: it comes before the media queries answer, so the
 * navigation of the old width still takes its room. The size of the frame is observed instead. The browser
 * reports it when the new layout is complete, and before it is painted.
 */
export function useAnchoredOverlays(...frame: Readonly<Ref<HTMLElement | null>>[]) {
  const { root } = getCurrentInstance()!
  const observer = new ResizeObserver(() => {
    closeTooltips()
    if (isAnythingPlaced()) alignWithin(root.subTree)
  })
  watch(
    frame,
    (elements) => {
      observer.disconnect()
      for (const element of elements) if (element) observer.observe(element, WITHOUT_SCROLLBAR)
    },
    { immediate: true, flush: 'post' },
  )
  onUnmounted(() => observer.disconnect())
}
