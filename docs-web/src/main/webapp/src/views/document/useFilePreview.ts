import { computed, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useToast } from 'primevue/usetoast'
import type { DocumentDetail } from '../../api/document'
import type { PreviewFile } from '../../components/FilePreviewDialog.vue'

/** Which file the preview dialog shows, kept in step with the `?file=` of the address. */
export function useFilePreview(doc: Ref<DocumentDetail | undefined>) {
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()
  const toast = useToast()

  // The safe in-app preview (#144). The list's double-click / icon, and the grid's generic
  // card, all route here. They deliberately do NOT open the original file URL: the backend
  // serves it as an attachment under a locked-down CSP (a stored-XSS control), so opening
  // it only triggers a download. The dialog renders a derived, safe representation per type
  // and keeps the original URL behind a single explicit Download control.
  const previewVisible = ref(false)
  const previewFile = ref<PreviewFile | null>(null)
  function openPreview(file: PreviewFile) {
    previewFile.value = { id: file.id, name: file.name, mimetype: file.mimetype, rotation: file.rotation }
    previewVisible.value = true
  }

  // --- File deep link (#192) ---------------------------------------------------------
  // `?file=<id>` on this route and the preview dialog are two views of ONE piece of state,
  // kept in sync in both directions:
  //
  //   URL → preview  a known id opens the preview on that file as soon as the document's
  //                  files have resolved; an unknown/stale id (deleted, or moved to another
  //                  document) opens nothing, is cleared out of the URL and warns once.
  //   preview → URL  opening writes the key, closing removes it — always by REPLACE, never
  //                  push, exactly like the DocumentList filter params: a preview is a view
  //                  of the current page, not a history entry of its own.
  //
  // The two directions feed each other (a replace re-fires the route watcher, which would
  // re-open the preview, which would replace again), so BOTH writers are guarded by a
  // value-equality check against the state the other side already holds. `syncFileParam` is
  // the only place the URL is written, and it returns early when the URL already says what
  // the app shows; `hydrateFromRoute` returns early when the preview already shows what the
  // URL says.
  //
  // The query is edited SURGICALLY ({...route.query} minus/plus the one key) rather than
  // rebuilt, so any other param on the route — present or future — survives untouched.

  // The id whose "no such file" warning has already been shown. The clearing replace is
  // asynchronous, so a document refetch can re-run the resolution while the dead id is still
  // in the URL; without this the same dead link would toast on every refetch.
  let warnedMissingId: string | null = null

  // The `file` value this component last reconciled with, which distinguishes "the URL never
  // carried a param" from "the URL carried one and it was taken away". Only the latter closes
  // a preview. The same asynchrony is why: a refetch landing between the user opening the
  // preview and the replace arriving would otherwise see no param yet and close the dialog
  // the user had just opened.
  let appliedFileParam: string | null = null

  // The scalar `file` param, or undefined when absent OR malformed. Repeated params arrive as
  // an array (?file=a&file=b) and name no single file, so they are inactive — and, like
  // DocumentList's invalid filter values, canonicalized out of the URL rather than left to sit.
  const fileParam = computed(() => {
    const raw = route.query.file
    return typeof raw === 'string' && raw ? raw : undefined
  })

  // Sentinel for a param that IS present but names no single file (repeated key, or bare
  // `?file=`). It can never equal a target id, so such a value always gets rewritten instead
  // of being mistaken for "absent" by the equality guard below and left in the URL forever.
  const MALFORMED_FILE_PARAM = Symbol('malformed file param')

  function currentFileParam(): string | undefined | typeof MALFORMED_FILE_PARAM {
    const raw = route.query.file
    if (raw === undefined) return undefined
    return typeof raw === 'string' && raw ? raw : MALFORMED_FILE_PARAM
  }

  // The target of a replace that has been issued but is not yet visible in `route`. Two
  // distinct writers can ask for the SAME replacement in one tick — the missing-file branch
  // clears the param and, by closing the stale preview, makes the preview watcher ask to
  // clear it too — and a refetch arriving before the navigation settles re-runs the whole
  // resolution against a URL that still holds the old value. Both would re-issue an identical
  // replace. `undefined` means nothing is in flight; `null` is a real target ("remove the
  // key"), which is why absence cannot be spelled as null here.
  let pendingFileParam: string | null | undefined = undefined

  function syncFileParam(fileId: string | null) {
    const current = currentFileParam()
    const target = fileId ?? undefined
    // Loop guard AND no-op guard: the URL already carries exactly this value, and nothing
    // this component asked for is outstanding any more.
    if (target === current) {
      pendingFileParam = undefined
      return
    }
    // The identical write is already on its way — asking twice changes nothing.
    if (pendingFileParam !== undefined && (pendingFileParam ?? undefined) === target) return
    pendingFileParam = fileId
    const query = { ...route.query }
    if (fileId) query.file = fileId
    else delete query.file
    router.replace({ name: 'document-view-content', params: route.params, query })
  }

  function hydrateFromRoute() {
    // A replace this component issued has landed — nothing is outstanding any more.
    if (pendingFileParam !== undefined && currentFileParam() === (pendingFileParam ?? undefined)) {
      pendingFileParam = undefined
    }
    // An unresolved document is not a missing file: wait for the detail query before judging
    // the id. `files` is always present on a loaded document.
    if (!doc.value) return
    const raw = route.query.file
    const id = fileParam.value
    if (!id) {
      // Malformed-but-present (array / empty) values are canonicalized away…
      if (raw !== undefined) syncFileParam(null)
      // …and a param this component had ALREADY applied, now gone (Back, or an in-app
      // navigation that dropped it), closes the preview it had opened. Writing the URL back
      // here is what the equality guard in syncFileParam prevents.
      if (appliedFileParam !== null && previewVisible.value) {
        previewVisible.value = false
        previewFile.value = null
      }
      appliedFileParam = null
      return
    }
    const file = (doc.value.files ?? []).find((f) => f.id === id)
    if (!file) {
      // The file the link named is gone (deleted, or moved to another document). The URL is
      // authoritative, so ANY preview closes here — not just one of this id. A navigation to
      // a dead link while file A is on screen must not leave A standing: the user would go on
      // reading A while the address bar names, and then disclaims, something else.
      if (previewVisible.value) {
        previewVisible.value = false
        previewFile.value = null
      }
      appliedFileParam = null
      syncFileParam(null)
      if (warnedMissingId !== id) {
        warnedMissingId = id
        toast.add({ severity: 'warn', summary: t('ui.file_view.link_not_found'), life: 4000 })
      }
      return
    }
    appliedFileParam = id
    // Already showing it — this is the arm of the guard that stops open→replace→open.
    if (previewVisible.value && previewFile.value?.id === id) return
    openPreview(file)
  }

  // Re-resolve on BOTH inputs: the param itself (cold load, in-app Back, a second deep link)
  // and the document's file set (the cold-load case where the id arrives before the files,
  // and a refetch that removes the previewed file).
  watch(
    [() => route.query.file, () => doc.value?.id, () => (doc.value?.files ?? []).map((f) => f.id).join(',')],
    () => hydrateFromRoute(),
    { immediate: true },
  )

  // The other direction. Collapsing "which file is on screen" into one value keeps open,
  // close and re-target on a single writer.
  watch(
    () => (previewVisible.value ? (previewFile.value?.id ?? null) : null),
    (id) => syncFileParam(id),
  )

  return {
    previewVisible,
    previewFile,
    openPreview,
  }
}
