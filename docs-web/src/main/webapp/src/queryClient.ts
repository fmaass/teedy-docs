import { nextTick } from 'vue'
import { QueryClient, type Query } from '@tanstack/vue-query'
import { queryKeys } from './api/queryKeys'
import { onSessionReset } from './sessionReset'

// The app's one QueryClient, in its own module so the session reset can reach it without importing
// main.ts (which imports the router, which imports the stores).
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

// GET /api/theme is the instance's branding: public, the same for every account, and watched from
// the app root with no expiry. Resetting it would strip a custom brand from the login page until
// the next sign-in.
const accountScoped = (query: Query) => query.queryKey[0] !== queryKeys.theme()[0]

// Bumped by every reset: a refetch queued for one session is dropped when a later reset (a logout,
// another account) has already superseded that session by the time it would run.
let resetGeneration = 0

onSessionReset((sessionStarted) => {
  const generation = ++resetGeneration
  void queryClient.cancelQueries({ predicate: accountScoped })
  // Not queryClient.clear(): a query removed from under the observers watching it leaves them
  // showing its last data. The tag-filter store's queries live as long as the store does — across
  // logout — so watched queries are reset in place (data gone, observer still bound to the cache)
  // and only the queries nobody watches are dropped.
  queryClient.removeQueries({ predicate: (query) => accountScoped(query) && query.getObserversCount() === 0 })
  for (const query of queryClient.getQueryCache().findAll({ predicate: accountScoped })) query.reset()
  queryClient.getMutationCache().clear()
  // Nothing is fetched on the way out: there is no session to fetch with. When an account comes in,
  // the queries still watched are fetched for it — after the watchers have flushed, so a query the
  // other reset handlers just switched off (tag facets for a now-empty selection) is not among them.
  if (sessionStarted) {
    void nextTick(() => {
      if (generation === resetGeneration) void queryClient.refetchQueries({ type: 'active', predicate: accountScoped })
    })
  }
})
