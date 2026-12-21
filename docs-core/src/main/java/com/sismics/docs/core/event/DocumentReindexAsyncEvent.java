package com.sismics.docs.core.event;

import com.google.common.base.MoreObjects;

import java.util.Collection;
import java.util.List;

/**
 * Post-commit request to refresh the search entries of documents whose indexed text changed although the
 * documents themselves were not edited (a comment, a restore from the trash). Distinct from
 * {@link DocumentUpdatedAsyncEvent}, which records the acting user as a contributor and triggers the
 * document-updated webhook.
 */
public class DocumentReindexAsyncEvent {
    /**
     * IDs of the documents to re-index.
     */
    private final List<String> documentIdList;

    /**
     * True to re-index the files of the documents too.
     */
    private final boolean files;

    public DocumentReindexAsyncEvent(Collection<String> documentIds, boolean files) {
        this.documentIdList = List.copyOf(documentIds);
        this.files = files;
    }

    public List<String> getDocumentIdList() {
        return documentIdList;
    }

    public boolean isFiles() {
        return files;
    }

    @Override
    public String toString() {
        return MoreObjects.toStringHelper(this)
                .add("documentIdList", documentIdList)
                .add("files", files)
                .toString();
    }
}
