import { useToast } from 'primevue/usetoast'
import { useI18n } from 'vue-i18n'
import { pageShell } from '../shellPreference'
import { apiErrorDetail } from '../utils/apiError'

/**
 * Reports a save that failed. The new shell adds the server's reason and leaves it longer on screen; the
 * old shell keeps its plain message, as its screens and tests know it.
 */
export function useSaveFailure(): (summary: string, error: unknown) => void {
  const toast = useToast()
  const isNewShell = pageShell() === 'new'
  return (summary, error) =>
    toast.add(
      isNewShell
        ? { severity: 'error', summary, detail: apiErrorDetail(error), life: 5000 }
        : { severity: 'error', summary, life: 3000 },
    )
}

/** Says which emptied fields the server kept, because they cannot be emptied from the page. */
export function useKeptNote(): (labels: string[]) => void {
  const toast = useToast()
  const { t } = useI18n()
  return (labels) =>
    toast.add({ severity: 'warn', summary: t('ui.settings.kept_stored', { fields: labels.join(', ') }), life: 5000 })
}
