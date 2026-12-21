import { useRouter } from 'vue-router'
import { useAuthStore } from '../stores/auth'

// A change on an administrator-only page can take the right from the person making it. Their rights are read
// again, and once the right is gone the router's own guard is passed again: it takes them off the page the
// way it does for anybody without the right.
export function useOwnRightsRecheck() {
  const auth = useAuthStore()
  const router = useRouter()
  return async function recheckOwnRights() {
    await auth.fetchCurrentUser()
    if (auth.serverUnavailable || auth.isAdmin) return
    await router.replace({ path: router.currentRoute.value.fullPath, force: true })
  }
}
