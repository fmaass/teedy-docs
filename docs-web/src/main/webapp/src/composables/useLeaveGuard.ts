import { computed, onScopeDispose, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, type RouteLocation, type RouteLocationNormalized } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useConfirm } from 'primevue/useconfirm'
import { useConfirmDanger } from './useConfirmDanger'
import { useAuthStore } from '../stores/auth'
import { isDestinationDecided } from '../documentReplacement'
import { isLoginAddress } from '../loginAddress'
import { isSessionExpired, registerLeaveGuard } from '../leaveQuestions'

type Values = Record<string, unknown>

export interface LeaveGuardOptions {
  /** The editable values, each in a form that compares by its JSON. */
  values: () => Values
  /** Work besides the values that leaving would drop, such as files waiting for upload. */
  pending?: () => boolean
  /** Whether a save or an upload is under way. */
  running?: () => boolean
  /** Accepts further spellings of a saved value as unchanged. */
  isSame?: (field: string, current: unknown, saved: unknown) => boolean
  /** The page is being left, with or without a question: whatever still runs has to stop. */
  onLeave?: () => void
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// The same screen of the same record, whatever the query says.
const isSameTarget = (to: RouteLocationNormalized, from: RouteLocationNormalized) =>
  to.name === from.name && sameJson(to.params, from.params)

// A guard's redirect runs the guards again; this is what both runs have in common.
const requested = (to: RouteLocationNormalized): RouteLocation => to.redirectedFrom ?? to

/**
 * Asks before unsaved work is lost: on a route change, on a switch of the record within the same
 * component, on a sign-out, and through the browser's own prompt when the tab is closed.
 *
 * The page owns its form. It reports the current values, and calls `setSaved` whenever it learns what
 * is stored: after loading, for each default that arrives later, and after a save.
 */
export function useLeaveGuard(options: LeaveGuardOptions) {
  const { t } = useI18n()
  const confirm = useConfirm()
  const { confirmDanger } = useConfirmDanger()
  const auth = useAuthStore()

  const saved = shallowRef<Values>(options.values())

  function differs(field: string, current: unknown): boolean {
    const stored = saved.value[field]
    return !sameJson(current, stored) && !options.isSame?.(field, current, stored)
  }

  function isChanged(field: string): boolean {
    return differs(field, options.values()[field])
  }

  function setSaved(values: Values): void {
    saved.value = { ...saved.value, ...values }
  }

  const unsaved = computed(
    () =>
      !!options.running?.() ||
      !!options.pending?.() ||
      Object.entries(options.values()).some(([field, value]) => differs(field, value)),
  )

  // Once the session is over, the next account must not wait for what the previous one answers.
  const isSessionOver = () => isDestinationDecided() || isSessionExpired() || auth.isAnonymous

  // Null when the user went back to the page without answering.
  type Answer = boolean | null
  let question: { show: () => void; answer: Promise<Answer>; settle: (answer: Answer) => void } | null = null

  function openQuestion() {
    let resolve!: (answer: Answer) => void
    const answer = new Promise<Answer>((r) => (resolve = r))
    const settle = (given: Answer) => {
      if (question?.settle !== settle) return
      question = null
      if (given) options.onLeave?.()
      resolve(given)
    }
    const show = () =>
      confirmDanger({
        header: t('ui.leave_guard.title'),
        message: t(options.running?.() ? 'ui.leave_guard.message_running' : 'ui.leave_guard.message'),
        icon: 'pi pi-exclamation-triangle',
        acceptLabel: t('ui.leave_guard.discard'),
        rejectLabel: t('ui.leave_guard.keep'),
        defaultFocus: 'reject',
        accept: () => settle(true),
        reject: () => settle(false),
        // Escape and the close button end here only.
        onHide: () => settle(false),
      })
    return { show, answer, settle }
  }

  function ask(): Promise<Answer> {
    question ??= openQuestion()
    // Shown again for every caller: there is one dialog for the whole app, and another confirmation
    // may have taken it over, which would leave this question without an answer.
    question.show()
    return question.answer
  }

  function closeQuestion(answer: Answer): void {
    if (!question) return
    question.settle(answer)
    confirm.close()
  }

  /** Anything but true means the page stays. */
  async function confirmLeave(): Promise<Answer> {
    if (unsaved.value && !isSessionOver()) return ask()
    options.onLeave?.()
    return true
  }

  /** Whether the user is deciding right now; the page must not navigate by itself meanwhile. */
  const isAsking = () => question !== null

  let agreed: RouteLocation | null = null

  async function guard(to: RouteLocationNormalized, from: RouteLocationNormalized): Promise<boolean> {
    if (isSameTarget(to, from)) {
      closeQuestion(null)
      return true
    }
    if (to.redirectedFrom && requested(to) === agreed) return true
    const answer = await confirmLeave()
    if (answer) agreed = requested(to)
    // Without an answer another navigation has taken over, and the router drops this one. Refusing it
    // would also step the history back, from an address it no longer is at.
    if (answer !== false) return true
    // Refusing makes vue-router step the history back, which would race the document's replacement.
    return isSessionOver() ? new Promise<never>(() => {}) : false
  }
  onBeforeRouteLeave(guard)
  onBeforeRouteUpdate(guard)

  function warnBeforeUnload(event: BeforeUnloadEvent): void {
    if (isSessionOver()) return
    event.preventDefault()
    // Browsers that predate the standard behaviour look at this instead.
    event.returnValue = true
  }

  let warning = false
  function setWarning(on: boolean): void {
    if (on === warning) return
    warning = on
    if (on) window.addEventListener('beforeunload', warnBeforeUnload)
    else window.removeEventListener('beforeunload', warnBeforeUnload)
  }

  watch(
    unsaved,
    (value) => {
      setWarning(value)
      // A save that completes while the question is open has answered it.
      if (!value) closeQuestion(true)
    },
    { immediate: true },
  )

  const unregister = registerLeaveGuard({
    confirmLeave,
    onSessionExpired: () => {
      // Anywhere else the address is about to change to the login page, and that navigation replaces
      // the document. Here it is this very question that holds it up.
      if (isLoginAddress()) closeQuestion(true)
    },
  })

  onScopeDispose(() => {
    unregister()
    setWarning(false)
    closeQuestion(true)
  })

  return { isChanged, setSaved, confirmLeave, isAsking }
}
