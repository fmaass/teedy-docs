import { getDocument, updateDocument } from '../../../api/document'

/**
 * Changes one field of a document and leaves everything else as the server has it.
 *
 * Tags can only be stored as a complete set, so adding or removing one reads the present set first. The changes
 * run one after the other: two at the same time would start from the same set, and the second would undo the
 * first.
 */
export function useDocumentChanges() {
  let last: Promise<unknown> = Promise.resolve()

  function inTurn<T>(change: () => Promise<T>): Promise<T> {
    const mine = last.then(change)
    last = mine.catch(() => undefined)
    return mine
  }

  function changeTags(id: string, next: (present: string[]) => string[]) {
    return inTurn(async () => {
      const { tags } = await readCurrentDocument(id)
      const wanted = next(tags.map((tag) => tag.id))
      await updatePartOfDocument(id, wanted.length ? wanted.map((tag) => ['tags', tag]) : [['clear', 'tags']])
    })
  }

  return {
    addTag: (id: string, tagId: string) => changeTags(id, (present) => [...new Set([...present, tagId])]),
    removeTag: (id: string, tagId: string) => changeTags(id, (present) => present.filter((tag) => tag !== tagId)),
    setLanguage: (id: string, language: string) => inTurn(() => updatePartOfDocument(id, [['language', language]])),
  }
}

export type DocumentChanges = ReturnType<typeof useDocumentChanges>

/** Changes only what is named. */
async function updatePartOfDocument(id: string, fields: string[][]) {
  const { data } = await updateDocument(id, new URLSearchParams([['partial', 'true'], ...fields]))
  expectAnswerAbout(id, data)
}

/** A document without tags has an empty list of them. No list at all is no answer, or every tag would be lost. */
async function readCurrentDocument(id: string) {
  const { data } = await getDocument(id, false)
  expectAnswerAbout(id, data)
  if (!Array.isArray(data.tags)) throw new Error('The answer has no tags')
  return data
}

/** A proxy can answer with a page of its own and status 200. The server names the document it means. */
function expectAnswerAbout(id: string, data: { id?: string } | undefined) {
  if (data?.id !== id) throw new Error('The answer is not about this document')
}
