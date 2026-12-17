import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Only the network is stubbed: file.ts (getFileList, getFileUrl, the generation record) and the
// shared poller run for real, so these tests see the URL a rendered thumbnail would ask for.
const mock = vi.hoisted(() => ({
  get: vi.fn((..._args: unknown[]) => Promise.resolve({ data: {} as unknown })),
}))
vi.mock('./client', () => ({ default: mock }))

import { getFileUrl, resetThumbnailGenerations } from './file'
import { watchProcessingThumbnails, resetThumbnailWatch, WATCH_LIMIT_MS } from './thumbnailReadiness'
import { POLL_INTERVAL_MS } from '../utils/fileProcessing'

// GET /file/list?id=<doc> answers from this table: fileId → processing, per document.
let served: Record<string, Record<string, boolean>>
function serveFileList() {
  mock.get.mockImplementation((path: unknown, config: unknown) => {
    const documentId = (config as { params: { id: string } }).params.id
    const files = Object.entries(served[documentId] ?? {}).map(([id, processing]) => ({ id, processing }))
    return Promise.resolve({ data: { files } })
  })
}

async function tick() {
  await vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS)
}

beforeEach(() => {
  vi.useFakeTimers()
  mock.get.mockReset()
  served = {}
  serveFileList()
  resetThumbnailWatch()
  resetThumbnailGenerations()
})

afterEach(() => {
  resetThumbnailWatch()
  vi.useRealTimers()
})

describe('watchProcessingThumbnails (#343)', () => {
  it('changes the thumb URL once a watched file stops processing, and only then', async () => {
    served = { d1: { f1: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb')

    await tick()
    expect(mock.get).toHaveBeenCalledWith('/file/list', { params: { id: 'd1' } })
    expect(getFileUrl('f1', 'thumb'), 'still processing: the URL stays').toBe('api/file/f1/data?size=thumb')

    served.d1.f1 = false
    await tick()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb&g=1')

    // Done: the watch ends, nothing polls any more.
    const calls = mock.get.mock.calls.length
    await tick()
    await tick()
    expect(mock.get.mock.calls.length).toBe(calls)
  })

  it('never polls, and never changes a URL, for files that are not processing', async () => {
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: false }, { id: 'f2' }])
    watchProcessingThumbnails('d2', [])
    watchProcessingThumbnails('d3', undefined)
    await tick()
    await tick()
    expect(mock.get).not.toHaveBeenCalled()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb')
  })

  it('stops polling a file that never finishes once WATCH_LIMIT_MS has passed', async () => {
    served = { d1: { f1: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS + 2 * POLL_INTERVAL_MS)
    const calls = mock.get.mock.calls.length
    expect(calls).toBeGreaterThan(0)
    expect(calls).toBeLessThanOrEqual(Math.ceil(WATCH_LIMIT_MS / POLL_INTERVAL_MS) + 1)
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(mock.get.mock.calls.length, 'no poll after the bound').toBe(calls)
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb')
  })

  it('a later sighting of a watched file does not extend its bound', async () => {
    served = { d1: { f1: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS - POLL_INTERVAL_MS)
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(3 * POLL_INTERVAL_MS)
    const calls = mock.get.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(mock.get.mock.calls.length).toBe(calls)
  })

  it('keeps polling through a failed request, still inside the bound', async () => {
    served = { d1: { f1: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    mock.get.mockRejectedValueOnce(new Error('network'))
    await tick()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb')
    served.d1.f1 = false
    await tick()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb&g=1')
  })

  it('drops a file that left the document without touching its URL', async () => {
    served = { d1: { f2: false } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await tick()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb')
    const calls = mock.get.mock.calls.length
    await tick()
    expect(mock.get.mock.calls.length).toBe(calls)
  })

  it('watches files of several documents, each against its own file list', async () => {
    served = { d1: { f1: false }, d2: { f2: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    watchProcessingThumbnails('d2', [{ id: 'f2', processing: true }])
    await tick()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb&g=1')
    expect(getFileUrl('f2', 'thumb')).toBe('api/file/f2/data?size=thumb')
    served.d2.f2 = false
    await tick()
    expect(getFileUrl('f2', 'thumb')).toBe('api/file/f2/data?size=thumb&g=1')
  })

  it('a sighting during an in-flight poll never starts a second, overlapping poll', async () => {
    served = { d1: { f1: true } }
    let inFlight = 0
    let maxInFlight = 0
    let release: (() => void) | null = null
    mock.get.mockImplementation((_path: unknown, config: unknown) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      const documentId = (config as { params: { id: string } }).params.id
      return new Promise((resolve) => {
        release = () => {
          inFlight--
          const files = Object.entries(served[documentId] ?? {}).map(([id, processing]) => ({ id, processing }))
          resolve({ data: { files } })
        }
      })
    })
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await tick()
    expect(inFlight).toBe(1)
    // A detail refetch sees the file again (and a second one) while the poll is still waiting.
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }, { id: 'f3', processing: true }])
    await tick()
    await tick()
    expect(maxInFlight).toBe(1)
    release!()
    await vi.advanceTimersByTimeAsync(0)
    expect(inFlight).toBe(0)
  })

  it('leaves web and original URLs alone, and keeps rotation and share keys', async () => {
    served = { d1: { f1: false } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await tick()
    expect(getFileUrl('f1', 'thumb', undefined, 90)).toBe('api/file/f1/data?size=thumb&v=90&g=1')
    expect(getFileUrl('f1', 'thumb', 'share-9')).toBe('api/file/f1/data?size=thumb&share=share-9&g=1')
    expect(getFileUrl('f1', 'web')).toBe('api/file/f1/data?size=web')
    expect(getFileUrl('f1')).toBe('api/file/f1/data')
    expect(getFileUrl('other', 'thumb')).toBe('api/file/other/data?size=thumb')
  })

  it('keeps the generation key separate from a share id that spells one out', async () => {
    served = { d1: { f1: false } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await tick()
    expect(getFileUrl('f1', 'thumb', 's&g=9')).toBe('api/file/f1/data?size=thumb&share=s%26g%3D9&g=1')
  })

  it('a file processed again later gets a new URL again', async () => {
    served = { d1: { f1: false } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await tick()
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await tick()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb&g=2')
  })

  // Review round 1, finding 2: the reconciliation must judge only what it asked about.
  it('a file registered while a poll is in flight is not read as deleted by that older answer', async () => {
    served = { d1: { fA: true } }
    let answer: (() => void) | null = null
    watchProcessingThumbnails('d1', [{ id: 'fA', processing: true }])
    mock.get.mockImplementationOnce(() => {
      // The answer reflects the moment the request was served: only A, still processing.
      const files = [{ id: 'fA', processing: true }]
      return new Promise((resolve) => {
        answer = () => resolve({ data: { files } })
      })
    })
    await tick()
    expect(answer, 'the poll for d1 is in flight').not.toBeNull()
    // A detail refetch sees the newly uploaded B while that request is still out.
    watchProcessingThumbnails('d1', [{ id: 'fA', processing: true }, { id: 'fB', processing: true }])
    answer!()
    await vi.advanceTimersByTimeAsync(0)
    // B finishes; the next poll must still be watching it and re-point its URL.
    served = { d1: { fA: true, fB: false } }
    await tick()
    expect(getFileUrl('fB', 'thumb')).toBe('api/file/fB/data?size=thumb&g=1')
  })

  // Review round 1, finding 3: expiry ends the watch for this processing episode, not just once.
  it('a file still processing after its bound is not watched again by a later sighting', async () => {
    served = { d1: { f1: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS + 2 * POLL_INTERVAL_MS)
    const calls = mock.get.mock.calls.length
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(mock.get.mock.calls.length, 'no fresh watch for the same episode').toBe(calls)
  })

  it('after an expired episode is seen to complete, a new processing episode gets a fresh watch', async () => {
    served = { d1: { f1: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS + 2 * POLL_INTERVAL_MS)
    // A detail fetch shows it done (its thumbnail exists now), then a reprocess starts again.
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: false }])
    expect(getFileUrl('f1', 'thumb'), 'completion seen: ask for the real raster').toBe('api/file/f1/data?size=thumb&g=1')
    const calls = mock.get.mock.calls.length
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    served.d1.f1 = false
    await tick()
    expect(mock.get.mock.calls.length).toBeGreaterThan(calls)
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb&g=2')
  })

  // Review round 1, finding 1 (session end seen by the poll itself).
  it('a 401 from the poll ends every watch and forgets every generation', async () => {
    served = { d1: { f1: false }, d2: { f2: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await tick()
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb&g=1')
    watchProcessingThumbnails('d2', [{ id: 'f2', processing: true }])
    mock.get.mockRejectedValueOnce({ response: { status: 401 } })
    await tick()
    const calls = mock.get.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(mock.get.mock.calls.length, 'no poll after the session ended').toBe(calls)
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb')
  })

  it('a 403 or 404 for one document stops polling it, without touching other documents', async () => {
    served = { d1: { f1: true }, d2: { f2: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    watchProcessingThumbnails('d2', [{ id: 'f2', processing: true }])
    mock.get.mockImplementation((_path: unknown, config: unknown) => {
      const documentId = (config as { params: { id: string } }).params.id
      if (documentId === 'd1') return Promise.reject({ response: { status: 403 } })
      const files = Object.entries(served[documentId] ?? {}).map(([id, processing]) => ({ id, processing }))
      return Promise.resolve({ data: { files } })
    })
    await tick()
    await tick()
    await tick()
    const d1Calls = mock.get.mock.calls.filter((c) => (c[1] as { params: { id: string } }).params.id === 'd1').length
    expect(d1Calls, 'a refused document is asked once').toBe(1)
    served.d2.f2 = false
    await tick()
    expect(getFileUrl('f2', 'thumb')).toBe('api/file/f2/data?size=thumb&g=1')
  })

  // Review round 2, finding 3: a processing file moved to another document follows its new owner.
  it('a processing file moved to another document is watched there, under its original bound', async () => {
    served = { dA: { fF: true } }
    watchProcessingThumbnails('dA', [{ id: 'fF', processing: true }])
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS - 4 * POLL_INTERVAL_MS)
    // Moved: A no longer lists it, B's detail reports it still processing.
    served = { dA: {}, dB: { fF: true } }
    watchProcessingThumbnails('dB', [{ id: 'fF', processing: true }])
    await tick()
    served.dB.fF = false
    await tick()
    expect(getFileUrl('fF', 'thumb'), 'completion in B re-points the URL').toBe('api/file/fF/data?size=thumb&g=1')

    // The bound is the one from the first sighting under A, not a fresh one from the move.
    served = { dA: { fG: true } }
    watchProcessingThumbnails('dA', [{ id: 'fG', processing: true }])
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS - 2 * POLL_INTERVAL_MS)
    served = { dA: {}, dB: { fG: true } }
    watchProcessingThumbnails('dB', [{ id: 'fG', processing: true }])
    await vi.advanceTimersByTimeAsync(4 * POLL_INTERVAL_MS)
    const calls = mock.get.mock.calls.length
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    expect(mock.get.mock.calls.length, 'no poll past the original bound').toBe(calls)
  })

  // Review round 2, finding 4: a completion a detail reports counts, even right before expiry.
  it('a completion reported by a detail just before expiry bumps the generation exactly once', async () => {
    served = { d1: { f1: true } }
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: true }])
    await vi.advanceTimersByTimeAsync(WATCH_LIMIT_MS - 1000)
    served.d1.f1 = false
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: false }])
    await vi.advanceTimersByTimeAsync(2000)
    expect(getFileUrl('f1', 'thumb')).toBe('api/file/f1/data?size=thumb&g=1')
    await vi.advanceTimersByTimeAsync(10 * POLL_INTERVAL_MS)
    watchProcessingThumbnails('d1', [{ id: 'f1', processing: false }])
    expect(getFileUrl('f1', 'thumb'), 'bumped once, not again').toBe('api/file/f1/data?size=thumb&g=1')
  })
})
