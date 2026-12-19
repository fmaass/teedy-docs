import { ref, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useQueryClient } from '@tanstack/vue-query'
import { useToast } from 'primevue/usetoast'
import type { DocumentDetail } from '../../api/document'
import { setRotation } from '../../api/file'
import { queryKeys } from '../../api/queryKeys'

/** The rotation of each file. The grid turns the files, and the image previews load them turned. */
export function useFileRotation(doc: Ref<DocumentDetail | undefined>) {
  const { t } = useI18n()
  const toast = useToast()
  const queryClient = useQueryClient()

  // Persisted, non-destructive image rotation, per file. The server bakes the rotation into the
  // served `_web` raster, so we do NOT apply any CSS transform to the image (that would double-rotate).
  // The stored rotation drives only (i) the absolute value computed on a rotate click and (ii) the
  // `?v=<rotation>` cache-bust key on the image URL. In-flight rotations are tracked so the URL and
  // the button stay disabled until the query refetch replaces `doc.value` with the persisted value.
  const pendingRotation = ref<Record<string, number>>({})
  const rotating = ref<Record<string, boolean>>({})

  // The rotation to render/cache-bust with: the optimistic in-flight value if present, else the
  // persisted server value on the file.
  function effectiveRotation(file: { id: string; rotation?: number }): number {
    return pendingRotation.value[file.id] ?? file.rotation ?? 0
  }

  async function persistRotation(file: { id: string; rotation?: number }, next: number) {
    const normalized = ((next % 360) + 360) % 360
    pendingRotation.value[file.id] = normalized
    rotating.value[file.id] = true
    try {
      await setRotation(file.id, normalized)
      // Invalidate BOTH the document detail (this view's files[].rotation + cache-bust) AND the
      // documents list (gallery/table/slide-over rows carry file_rotation and a cache-busted thumb
      // URL) so every consumer picks up the new rotation, not just this page.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['document', doc.value?.id] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.documents() }),
      ])
    } catch {
      toast.add({ severity: 'error', summary: t('ui.failed_rotate_file'), life: 3000 })
    } finally {
      // Drop the optimistic value: the refetched doc now carries the persisted rotation, and the
      // cache-bust key must follow the authoritative value from here on.
      delete pendingRotation.value[file.id]
      rotating.value[file.id] = false
    }
  }

  function rotateImageLeft(file: { id: string; rotation?: number }) {
    void persistRotation(file, effectiveRotation(file) + 270)
  }

  function rotateImageRight(file: { id: string; rotation?: number }) {
    void persistRotation(file, effectiveRotation(file) + 90)
  }

  return {
    rotating,
    effectiveRotation,
    persistRotation,
    rotateImageLeft,
    rotateImageRight,
  }
}
