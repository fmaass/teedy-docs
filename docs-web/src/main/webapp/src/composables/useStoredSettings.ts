import { computed, watch, type Ref } from 'vue'

interface StoredQuery<D> {
  data: Ref<D | undefined>
  isSuccess: Ref<boolean>
  isFetchedAfterMount: Ref<boolean>
}

type Values = object

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export const isBlank = (value: unknown) => value === '' || value === null || value === undefined

/**
 * Keeps a settings form in step with what the server stores. The form shows a cached read at once, but
 * only a read made after the page opened counts as loaded: the cache may be older than what another tab
 * stored since, and a form saves every field it shows. Each read replaces the fields the user has not
 * changed since the last known stored state; what the user typed stays.
 *
 * The query has to fetch on every mount (`refetchOnMount: 'always'`).
 */
export function useStoredSettings<D, V extends Values>(options: {
  query: StoredQuery<D>
  /** The form values a stored configuration means. */
  read: (data: D) => V
  values: () => V
  apply: (changes: Partial<V>) => void
  /** Told whenever the stored state is known anew, to tell the leave guard. */
  onStored?: (stored: V) => void
}) {
  let stored = options.values()

  function take(next: V): void {
    const current = options.values()
    const changes: Partial<V> = {}
    for (const key of Object.keys(next) as (keyof V)[]) {
      if (sameJson(current[key], stored[key])) changes[key] = next[key]
    }
    stored = next
    options.apply(changes)
    options.onStored?.(next)
  }

  watch(options.query.data, (data) => data !== undefined && take(options.read(data)), { immediate: true })

  return {
    loaded: computed(() => options.query.isSuccess.value && options.query.isFetchedAfterMount.value),
    stored: () => stored,
    /** After a save: the last stored state with what the request actually sent. */
    record(next: V): void {
      stored = next
      options.onStored?.(next)
    },
  }
}

/**
 * The stored state after a save that sends `sent` but leaves out the blank fields of `keepOnEmpty`,
 * which the server then keeps. `kept` names the fields the user emptied that therefore kept a value.
 */
export function storedAfterSave<V extends Values>(
  before: V,
  sent: Partial<V>,
  keepOnEmpty: readonly (keyof V)[],
): { stored: V; kept: (keyof V)[] } {
  const stored = { ...before }
  const kept: (keyof V)[] = []
  for (const key of Object.keys(sent) as (keyof V)[]) {
    if (keepOnEmpty.includes(key) && isBlank(sent[key])) {
      if (!isBlank(before[key])) kept.push(key)
    } else {
      stored[key] = sent[key] as V[keyof V]
    }
  }
  return { stored, kept }
}
