/**
 * Re-point thumbnail URLs at the real raster once a file's thumbnail has been generated (#343).
 *
 * Until the asynchronous processing of a new file has written its thumbnail, the data endpoint
 * answers `size=thumb` with a square stand-in at HTTP 200 — under the very URL it later serves the
 * real raster from. A browser keeps re-using an image it already decoded for a URL, so a list row
 * or document cover that asked too early shows the stand-in until a reload. A file that the
 * document detail reported as processing is therefore watched here, and when its processing ends
 * its thumbnail generation is bumped, which gives `getFileUrl` a new URL to ask.
 *
 * Module scope, not component scope: a user who goes back to the list right after an upload has
 * already left the document view by the time the thumbnail exists. The watch is bounded instead —
 * per file by WATCH_LIMIT_MS, and the poll runs only while a watched file is still processing.
 *
 * The watch belongs to ONE session. Logout is an SPA route change, so the auth store ends it on
 * every session transition (resetThumbnailSession), and anything requested under an earlier
 * session — a document detail, a poll — is discarded when it answers.
 */
import { getFileList, markThumbnailGenerated, resetThumbnailGenerations } from './file'
import { createProcessingPoller, POLL_INTERVAL_MS } from '../utils/fileProcessing'

/** How long one file is watched at most; past it the stand-in is left as is, as before #343. */
export const WATCH_LIMIT_MS = 3 * 60_000

interface Watched {
  documentId: string
  deadline: number
}

// fileId → the document whose /file/list reports it, and when watching it ends.
const watched = new Map<string, Watched>()
// Files whose watch ran out while they were still processing. Kept so a later sighting of the SAME
// processing episode cannot start a fresh bound; only a sighting of it done clears the entry.
const expired = new Set<string>()
// Bumped on every session transition; a request carries the value it was issued under.
let session = 0

function statusOf(error: unknown): number | undefined {
  return (error as { response?: { status?: number } } | null)?.response?.status
}

const poller = createProcessingPoller(async () => {
  const issuedUnder = session
  const now = Date.now()
  for (const [fileId, entry] of watched) {
    if (entry.deadline > now) continue
    watched.delete(fileId)
    expired.add(fileId)
  }
  const documentIds = new Set([...watched.values()].map((entry) => entry.documentId))
  for (const documentId of documentIds) {
    // Only what was watched when the request went out can be judged by its answer: a file
    // registered meanwhile may simply be newer than that answer.
    const asked = [...watched].filter(([, entry]) => entry.documentId === documentId)
    let items
    try {
      items = await getFileList(documentId)
    } catch (error) {
      if (session !== issuedUnder) return false
      const status = statusOf(error)
      if (status === 401) {
        // No session any more: nothing watched under it may be asked about again.
        resetThumbnailSession()
        return false
      }
      if (status === 403 || status === 404) {
        // Refused or gone: asking again cannot succeed, so stop asking about this document.
        for (const [fileId, entry] of asked) if (watched.get(fileId) === entry) watched.delete(fileId)
      }
      // Anything else is transient: the deadline still bounds the watch.
      continue
    }
    if (session !== issuedUnder) return false
    const processing = new Map(items.map((item) => [item.id, item.processing === true]))
    for (const [fileId, entry] of asked) {
      if (watched.get(fileId) !== entry || processing.get(fileId) === true) continue
      watched.delete(fileId)
      // A file gone from the list was deleted or moved; there is no thumbnail of it to refresh.
      if (processing.has(fileId)) markThumbnailGenerated(fileId)
    }
  }
  return watched.size > 0
}, POLL_INTERVAL_MS)

/**
 * Watch every file of a document detail that is still processing. Fed from each fetch of the
 * document detail, so a later fetch of an already-watched file keeps its original deadline: the
 * bound is from the first sighting, not the last, and follows the file if it moves to another
 * document. A file whose bound ran out is watched again only after a sighting of it done.
 */
export function watchProcessingThumbnails(
  documentId: string,
  files: ReadonlyArray<{ id: string; processing?: boolean }> | null | undefined,
): void {
  const deadline = Date.now() + WATCH_LIMIT_MS
  for (const file of files ?? []) {
    if (file.processing !== true) {
      // Seen done, watched or expired alike: its thumbnail exists now, so its URL moves on once.
      if (watched.delete(file.id) || expired.delete(file.id)) markThumbnailGenerated(file.id)
      continue
    }
    const current = watched.get(file.id)
    if (current) {
      // Moved to another document while processing: follow it there under its original bound. The
      // new entry also makes the previous owner's in-flight answer fail the identity check.
      if (current.documentId !== documentId) watched.set(file.id, { documentId, deadline: current.deadline })
    } else if (!expired.has(file.id)) {
      watched.set(file.id, { documentId, deadline })
    }
  }
  if (watched.size > 0) poller.ensurePolling(true)
}

/**
 * Fetch a document detail and watch its processing files — unless the session changed while the
 * request was out, in which case the answer belongs to the previous account and is not watched.
 */
export async function fetchWatchingThumbnails<
  T extends { id: string; files?: ReadonlyArray<{ id: string; processing?: boolean }> },
>(fetchDetail: () => Promise<T>): Promise<T> {
  const issuedUnder = session
  const detail = await fetchDetail()
  if (session === issuedUnder) watchProcessingThumbnails(detail.id, detail.files)
  return detail
}

/** End the watch for the current session: every watch, every expiry, every recorded generation. */
export function resetThumbnailSession(): void {
  session++
  watched.clear()
  expired.clear()
  resetThumbnailGenerations()
  poller.stop()
}

/** Test seam: forget every watch and stop the poll. */
export function resetThumbnailWatch(): void {
  resetThumbnailSession()
}
