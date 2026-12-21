package com.sismics.docs.core.event;

import com.google.common.base.MoreObjects;

import java.util.Collection;
import java.util.List;

/**
 * Post-commit request to remove the search entries of documents and files whose rows are gone for good.
 * Distinct from {@link DocumentDeletedAsyncEvent} and {@link FileDeletedAsyncEvent}, which also trigger
 * webhooks and delete the stored file.
 */
public class IndexEntriesDeletedAsyncEvent {
    /**
     * Document and file IDs.
     */
    private final List<String> idList;

    public IndexEntriesDeletedAsyncEvent(Collection<String> ids) {
        this.idList = List.copyOf(ids);
    }

    public List<String> getIdList() {
        return idList;
    }

    @Override
    public String toString() {
        return MoreObjects.toStringHelper(this)
                .add("count", idList.size())
                .toString();
    }
}
