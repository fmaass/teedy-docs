package com.sismics.docs.core.util;

import com.sismics.docs.core.dao.DocumentMetadataDao;
import com.sismics.docs.core.dao.dto.DocumentMetadataDto;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.List;

/**
 * One-shot startup backfill of the comparable number on metadata values stored before the column existed
 * (see ADR-0030 and ADR-0033). It computes the number with {@link MetadataUtil#toNumber}, the same code
 * every write uses.
 *
 * <p><b>Idempotent.</b> Only values of INTEGER, FLOAT and DATE definitions that have no number are read, so
 * a later start reads just the ones that can never get one: a text that cannot be read as its type, or a
 * float that is not finite. Those match the query forever, which is why the run pages by ID past the last
 * row it read and never loops "until none are left".
 *
 * <p><b>Transactions.</b> Startup runs inside one transaction, and on PostgreSQL an SQL error aborts it as a
 * whole. The run therefore commits before its first batch, so a failure here cannot undo what startup wrote
 * earlier, and after each batch, so the next start continues instead of starting over. Because it commits,
 * it belongs only in a transaction opened for startup itself ({@code AppContext.warmUp}).
 */
public final class MetadataNumberBackfillUtil {
    private static final Logger log = LoggerFactory.getLogger(MetadataNumberBackfillUtil.class);

    /** Values read and written per transaction. */
    private static final int BATCH_SIZE = 500;

    /** How many unreadable values the summary names. */
    private static final int MAX_LOGGED_IDS = 10;

    private MetadataNumberBackfillUtil() {
        // Utility class
    }

    /**
     * Stores the missing numbers. Must run in an active transaction, which it commits; the caller is left
     * with a fresh one, also when this throws because of a failed batch.
     *
     * @return the number of values that were given a number
     */
    public static int backfillNumbers() {
        return backfillNumbers(BATCH_SIZE);
    }

    static int backfillNumbers(int batchSize) {
        TransactionUtil.commit();
        try {
            return fillAll(batchSize);
        } catch (RuntimeException e) {
            restartTransaction(e);
            throw e;
        }
    }

    private static int fillAll(int batchSize) {
        DocumentMetadataDao documentMetadataDao = new DocumentMetadataDao();
        int filledCount = 0;
        int unreadableCount = 0;
        List<String> unreadableIds = new ArrayList<>();

        String lastId = "";
        List<DocumentMetadataDto> batch;
        do {
            batch = documentMetadataDao.findWithoutNumber(lastId, batchSize);
            for (DocumentMetadataDto metadata : batch) {
                lastId = metadata.getId();
                Double number;
                try {
                    number = MetadataUtil.toNumber(metadata.getType(), metadata.getValue());
                } catch (NumberFormatException e) {
                    unreadableCount++;
                    if (unreadableIds.size() < MAX_LOGGED_IDS) {
                        unreadableIds.add(metadata.getId());
                    }
                    continue;
                }
                if (number != null) {
                    filledCount += documentMetadataDao.fillNumber(metadata.getId(), metadata.getValue(), number);
                }
            }
            TransactionUtil.commit();
        } while (batch.size() == batchSize);

        if (unreadableCount > 0) {
            // IDs only: the value is what a user typed.
            log.warn("{} metadata value(s) cannot be read as the number or date their field asks for, so a"
                            + " number or date search will not find them. Row IDs in T_DOCUMENT_METADATA"
                            + " (first {}): {}",
                    unreadableCount, MAX_LOGGED_IDS, String.join(", ", unreadableIds));
        }
        return filledCount;
    }

    /**
     * Replaces the transaction a failed batch ran in, which can no longer be committed. Does nothing when
     * the commit itself failed: that has already ended the transaction, and its owner handles it.
     *
     * @param failure Failure of the batch
     */
    private static void restartTransaction(RuntimeException failure) {
        EntityManager em = ThreadLocalContext.get().peekEntityManager();
        if (em == null || !em.isOpen() || !em.getTransaction().isActive()) {
            return;
        }
        try {
            em.getTransaction().rollback();
            em.clear();
            TransactionBoundary.beginContinuation(em, em.getTransaction());
        } catch (RuntimeException e) {
            failure.addSuppressed(e);
        }
    }
}
