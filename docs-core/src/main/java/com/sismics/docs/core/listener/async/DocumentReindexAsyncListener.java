package com.sismics.docs.core.listener.async;

import com.google.common.eventbus.AllowConcurrentEvents;
import com.google.common.eventbus.Subscribe;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.FileDao;
import com.sismics.docs.core.event.DocumentReindexAsyncEvent;
import com.sismics.docs.core.event.IndexEntriesDeletedAsyncEvent;
import com.sismics.docs.core.model.context.AppContext;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.File;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.docs.core.util.indexing.IndexingHandler;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Index-only refresh of documents and files: no contributor, no webhook. Every run reads the committed state
 * again and writes keyed entries, so a repeated delivery changes nothing.
 */
public class DocumentReindexAsyncListener {
    /**
     * Logger.
     */
    private static final Logger log = LoggerFactory.getLogger(DocumentReindexAsyncListener.class);

    /**
     * Documents to re-index.
     *
     * @param event Document re-index event
     */
    @Subscribe
    @AllowConcurrentEvents
    public void on(final DocumentReindexAsyncEvent event) {
        if (log.isInfoEnabled()) {
            log.info("Document reindex event: " + event.toString());
        }

        for (String documentId : event.getDocumentIdList()) {
            TransactionUtil.handle(() -> {
                // The row lock is held until the entry is written: of two passes on the same document the
                // later one also reads later, so an older state never overwrites a newer one.
                Document document = new DocumentDao().getActiveByIdForUpdate(documentId);
                if (document == null) {
                    // Deleted since the event fired. A restore sends its own event.
                    return;
                }
                IndexingHandler indexingHandler = AppContext.getInstance().getIndexingHandler();
                indexingHandler.updateDocument(document);
                if (event.isFiles()) {
                    for (File file : new FileDao().getAllByDocumentId(documentId)) {
                        if (file.getDeleteDate() == null) {
                            indexingHandler.updateFile(file);
                        }
                    }
                }
            });
        }
    }

    /**
     * Documents and files whose rows are gone.
     *
     * @param event Index entries deleted event
     */
    @Subscribe
    @AllowConcurrentEvents
    public void on(final IndexEntriesDeletedAsyncEvent event) {
        if (log.isInfoEnabled()) {
            log.info("Index entries deleted event: " + event.toString());
        }

        AppContext.getInstance().getIndexingHandler().deleteDocuments(event.getIdList());
    }
}
