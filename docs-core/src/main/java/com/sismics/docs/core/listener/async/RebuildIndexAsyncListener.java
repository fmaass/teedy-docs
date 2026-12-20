package com.sismics.docs.core.listener.async;

import com.google.common.eventbus.Subscribe;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.FileDao;
import com.sismics.docs.core.event.RebuildIndexAsyncEvent;
import com.sismics.docs.core.model.context.AppContext;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.File;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.docs.core.util.indexing.IndexingHandler;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Listener on rebuild index.
 * 
 * @author bgamard
 */
public class RebuildIndexAsyncListener {
    /**
     * Logger.
     */
    private static final Logger log = LoggerFactory.getLogger(RebuildIndexAsyncListener.class);

    /**
     * Rebuild Lucene index.
     *
     * <p>Concurrent events are not allowed: a second rebuild clears what the first one wrote, and the first
     * one would then mark the index complete while the second is still filling it.</p>
     *
     * @param event Index rebuild event
     */
    @Subscribe
    public void on(final RebuildIndexAsyncEvent event) {
        if (log.isInfoEnabled()) {
            log.info("Rebuild index event: " + event.toString());
        }

        // Index write errors are logged by the handler and not thrown. A single one leaves the index incomplete.
        IndexingHandler indexingHandler = AppContext.getInstance().getIndexingHandler();
        AtomicBoolean complete = new AtomicBoolean(true);

        // Clear the index
        complete.compareAndSet(true, indexingHandler.clearIndex());

        // Index all documents
        TransactionUtil.handle(() -> {
            String lastId = "";
            DocumentDao documentDao = new DocumentDao();
            List<Document> documentList;
            do {
                documentList = documentDao.findAllAfter(lastId, 100);
                complete.compareAndSet(true, indexingHandler.createDocuments(documentList));
                if (!documentList.isEmpty()) {
                    lastId = documentList.get(documentList.size() - 1).getId();
                }
            } while (!documentList.isEmpty());
        });

        // Index all files
        TransactionUtil.handle(() -> {
            String lastId = "";
            FileDao fileDao = new FileDao();
            List<File> fileList;
            do {
                fileList = fileDao.findAllAfter(lastId, 100);
                complete.compareAndSet(true, indexingHandler.createFiles(fileList));
                if (!fileList.isEmpty()) {
                    lastId = fileList.get(fileList.size() - 1).getId();
                }
            } while (!fileList.isEmpty());
        });

        if (!complete.get() || !indexingHandler.markIndexComplete()) {
            log.error("Rebuilding index incomplete, the next start schedules it again");
            return;
        }

        if (log.isInfoEnabled()) {
            log.info("Rebuilding index done");
        }
    }
}
