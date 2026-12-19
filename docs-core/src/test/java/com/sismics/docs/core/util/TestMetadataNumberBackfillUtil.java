package com.sismics.docs.core.util;

import com.sismics.BaseTest;
import com.sismics.docs.core.constant.MetadataType;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.DocumentMetadataDao;
import com.sismics.docs.core.dao.MetadataDao;
import com.sismics.docs.core.model.context.AppContext;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.Metadata;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.jpa.EMF;
import jakarta.persistence.EntityManager;
import org.apache.log4j.AppenderSkeleton;
import org.apache.log4j.Level;
import org.apache.log4j.Logger;
import org.apache.log4j.spi.LoggingEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;

/**
 * The startup backfill of the comparable number on metadata values stored before the column existed.
 *
 * <p>The backfill commits, so these tests own their transactions and remove their rows afterwards.
 */
@Timeout(120)
public class TestMetadataNumberBackfillUtil extends BaseTest {

    private String documentId;
    private String integerId;
    private String floatId;
    private String dateId;
    private String stringId;

    @BeforeEach
    public void seedDefinitions() {
        TransactionUtil.handle(() -> {
            Document document = new Document();
            document.setUserId("admin");
            document.setLanguage("eng");
            document.setTitle("Backfill");
            document.setCreateDate(new Date());
            documentId = new DocumentDao().create(document, "admin");
            integerId = createDefinition(MetadataType.INTEGER);
            floatId = createDefinition(MetadataType.FLOAT);
            dateId = createDefinition(MetadataType.DATE);
            stringId = createDefinition(MetadataType.STRING);
        });
    }

    @AfterEach
    public void removeRows() {
        TransactionUtil.handle(() -> {
            sql("delete from T_DOCUMENT_METADATA where DME_IDDOCUMENT_C = '" + documentId + "'");
            sql("delete from T_METADATA where MET_ID_C in ('" + String.join("','", integerId, floatId, dateId, stringId) + "')");
            sql("delete from T_DOCUMENT where DOC_ID_C = '" + documentId + "'");
            sql("delete from T_CONFIG where CFG_ID_C like 'BACKFILL_%'");
        });
    }

    @Test
    public void fillsEachTypeOnceAndLogsOneSummary() {
        TransactionUtil.handle(() -> {
            insert("r1", integerId, "42");
            insert("r2", floatId, "-3.25");
            insert("r3", dateId, "1782864000000");
            insert("r4", stringId, "42");
            insert("r5", integerId, null);
            insert("r6", floatId, "NaN");
            insert("r7", integerId, "secret-a");
            insert("r8", dateId, "secret-b");
        });

        List<String> warnings = new ArrayList<>();
        Assertions.assertEquals(3, runInTransaction(500, warnings));
        Assertions.assertEquals(42d, number("r1"));
        Assertions.assertEquals(-3.25d, number("r2"));
        Assertions.assertEquals(1782864000000d, number("r3"));
        for (String id : List.of("r4", "r5", "r6", "r7", "r8")) {
            Assertions.assertNull(number(id), id);
        }
        Assertions.assertEquals(1, warnings.size(), "one summary, not one line per value: " + warnings);
        Assertions.assertTrue(warnings.get(0).contains("2 ") && warnings.get(0).contains("r7") && warnings.get(0).contains("r8"),
                "the summary counts and names the two unreadable values, not the non-finite one: " + warnings);
        Assertions.assertFalse(warnings.get(0).contains("r6"), warnings.get(0));
        Assertions.assertFalse(warnings.get(0).contains("secret"), "the log does not repeat what users typed");

        // Counted at the entity manager, so an update the backfill does not report would show as well.
        AtomicInteger updates = new AtomicInteger();
        try (EntityManager em = EMF.get().createEntityManager()) {
            ThreadLocalContext.get().setEntityManager(failingAtUpdate(em, 0, updates));
            em.getTransaction().begin();
            Assertions.assertEquals(0, MetadataNumberBackfillUtil.backfillNumbers());
            em.getTransaction().commit();
        } finally {
            ThreadLocalContext.cleanup();
        }
        Assertions.assertEquals(0, updates.get(), "the second run issues no update");
        Assertions.assertEquals(42d, number("r1"));
    }

    /** Nothing to fill is the state of every later start: no write and no warning. */
    @Test
    public void nothingToDoIsSilent() {
        List<String> warnings = new ArrayList<>();
        Assertions.assertEquals(0, runInTransaction(500, warnings));
        Assertions.assertEquals(List.of(), warnings);
    }

    /** A restore from the trash does not write metadata, so a trashed document's values need a number too. */
    @Test
    public void fillsValuesOfTrashedDocuments() {
        TransactionUtil.handle(() -> {
            insert("t1", integerId, "5");
            sql("update T_DOCUMENT set DOC_DELETEDATE_D = CURRENT_TIMESTAMP where DOC_ID_C = '" + documentId + "'");
        });
        Assertions.assertEquals(1, runInTransaction(500, new ArrayList<>()));
        Assertions.assertEquals(5d, number("t1"));
    }

    /**
     * Rows that can never get a number keep matching the query. Whole batches of them must neither stop the
     * run before the readable values behind them nor keep it going forever.
     */
    @Test
    public void pagesPastBatchesThatCannotBeFilled() {
        TransactionUtil.handle(() -> {
            for (int i = 1; i <= 5; i++) {
                insert("p" + i, integerId, "unreadable");
            }
            insert("p6", floatId, "Infinity");
            insert("p7", integerId, "7");
            insert("p8", integerId, "8");
        });
        Assertions.assertEquals(2, runInTransaction(2, new ArrayList<>()));
        Assertions.assertEquals(7d, number("p7"));
        Assertions.assertEquals(8d, number("p8"));
    }

    /** A value changed by somebody else between the read and the write keeps the number of its own writer. */
    @Test
    public void aValueChangedSinceTheReadIsLeftAlone() {
        TransactionUtil.handle(() -> insert("c1", integerId, "2"));
        TransactionUtil.handle(() -> Assertions.assertEquals(0, new DocumentMetadataDao().fillNumber("c1", "1", 1d)));
        Assertions.assertNull(number("c1"));
        TransactionUtil.handle(() -> Assertions.assertEquals(1, new DocumentMetadataDao().fillNumber("c1", "2", 2d)));
        TransactionUtil.handle(() -> Assertions.assertEquals(0, new DocumentMetadataDao().fillNumber("c1", "2", 3d)));
        Assertions.assertEquals(2d, number("c1"));
    }

    /** Nothing has been committed by a batch yet, so only the commit before the first one saves earlier writes. */
    @Test
    public void aFailingFirstBatchLosesNeitherEarlierWritesNorTheCallersTransaction() {
        failAtBatch(1);
        Assertions.assertNull(number("f1"));
        Assertions.assertNull(number("f2"));
        Assertions.assertEquals(2, runInTransaction(1, new ArrayList<>()), "the next start fills both");
    }

    @Test
    public void aFailingSecondBatchKeepsTheFirst() {
        failAtBatch(2);
        Assertions.assertEquals(1d, number("f1"), "the batch before the failure is kept");
        Assertions.assertNull(number("f2"));
        Assertions.assertEquals(1, runInTransaction(1, new ArrayList<>()), "the next start finishes the rest");
        Assertions.assertEquals(2d, number("f2"));
    }

    /**
     * Runs the backfill over two values in batches of one, with a real SQL error in the given batch. On
     * PostgreSQL that aborts the transaction it happens in, so what startup wrote earlier must already be
     * committed, and the caller must be left with a transaction it can still use.
     */
    private void failAtBatch(int batch) {
        TransactionUtil.handle(() -> {
            insert("f1", integerId, "1");
            insert("f2", integerId, "2");
        });

        AtomicInteger updates = new AtomicInteger();
        try (EntityManager em = EMF.get().createEntityManager()) {
            ThreadLocalContext.get().setEntityManager(failingAtUpdate(em, batch, updates));
            em.getTransaction().begin();
            insertMarker("BACKFILL_BEFORE");
            Assertions.assertThrows(RuntimeException.class, () -> MetadataNumberBackfillUtil.backfillNumbers(1));
            Assertions.assertEquals(batch, updates.get(), "the failure must be the injected one");
            insertMarker("BACKFILL_AFTER");
            em.getTransaction().commit();
        } finally {
            ThreadLocalContext.cleanup();
        }
        Assertions.assertEquals(2L, markerCount(), "the writes before and after the failure are both kept");
    }

    /**
     * An entity manager that counts the updates of the metadata table and lets one of them hit a missing
     * table instead (0 for none).
     */
    private static EntityManager failingAtUpdate(EntityManager em, int failingUpdate, AtomicInteger updates) {
        return (EntityManager) Proxy.newProxyInstance(TestMetadataNumberBackfillUtil.class.getClassLoader(),
                new Class<?>[]{EntityManager.class}, (proxy, method, args) -> {
                    if (method.getName().startsWith("create") && args != null && args[0] instanceof String statement
                            && statement.startsWith("update T_DOCUMENT_METADATA")
                            && updates.incrementAndGet() == failingUpdate) {
                        // Same parameters, so only the missing table can be what fails.
                        args = args.clone();
                        args[0] = statement.replace("T_DOCUMENT_METADATA", "T_NO_SUCH_TABLE");
                    }
                    try {
                        return method.invoke(em, args);
                    } catch (InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
    }

    /** The normal startup runs the backfill. */
    @Test
    public void normalStartupRunsTheBackfill() {
        TransactionUtil.handle(() -> insert("s1", integerId, "11"));
        shutDownAppContext();
        try {
            AppContext.warmUp();
            Assertions.assertEquals(11d, number("s1"));
        } finally {
            shutDownAppContext();
        }
    }

    /**
     * A context first built in the middle of somebody's transaction must not commit it: the write made
     * before the boot still rolls back. The numbers wait for the next normal start.
     */
    @Test
    public void aBootInsideAnotherTransactionDoesNotCommitIt() {
        TransactionUtil.handle(() -> insert("s2", integerId, "12"));
        for (Runnable boot : List.<Runnable>of(AppContext::getInstance, AppContext::warmUp)) {
            shutDownAppContext();
            try (EntityManager em = EMF.get().createEntityManager()) {
                ThreadLocalContext.get().setEntityManager(em);
                em.getTransaction().begin();
                insertMarker("BACKFILL_BEFORE");
                Assertions.assertEquals(1, skipMessagesOf(boot));
                em.getTransaction().rollback();
            } finally {
                ThreadLocalContext.cleanup();
            }
            Assertions.assertNotNull(AppContext.peekInstance(), "the context itself must have started");
            Assertions.assertEquals(0L, markerCount(), "the caller's rollback still undoes its own write");
            Assertions.assertNull(number("s2"));
        }

        shutDownAppContext();
        try {
            AppContext.warmUp();
            Assertions.assertEquals(12d, number("s2"));
        } finally {
            shutDownAppContext();
        }
    }

    /** A context first built by a completion callback, whose transaction is already over, skips it too. */
    @Test
    public void aBootFromACompletionCallbackSkipsTheBackfill() {
        TransactionUtil.handle(() -> insert("s3", integerId, "13"));
        shutDownAppContext();
        try {
            int skipped = skipMessagesOf(() -> TransactionUtil.handle(() -> ThreadLocalContext.get()
                    .getCompletionRegistry().registerAfterCommit(AppContext::getInstance)));
            Assertions.assertNotNull(AppContext.peekInstance(), "the context itself must have started");
            Assertions.assertEquals(1, skipped);
            Assertions.assertNull(number("s3"));
        } finally {
            shutDownAppContext();
        }
    }

    private static void shutDownAppContext() {
        AppContext appContext = AppContext.peekInstance();
        if (appContext != null) {
            appContext.shutDown();
        }
    }

    /** How often the application context says that it left the numbers to the next start. */
    private static int skipMessagesOf(Runnable boot) {
        List<String> messages = new ArrayList<>();
        capture(AppContext.class, Level.INFO, messages, () -> {
            boot.run();
            return null;
        });
        return (int) messages.stream().filter(message -> message.contains("the next normal start does it")).count();
    }

    private static void insertMarker(String id) {
        sql("insert into T_CONFIG (CFG_ID_C, CFG_VALUE_C) values ('" + id + "', 'x')");
    }

    private static long markerCount() {
        return inTransaction(() -> ((Number) ThreadLocalContext.get().getEntityManager()
                .createNativeQuery("select count(*) from T_CONFIG where CFG_ID_C in ('BACKFILL_BEFORE', 'BACKFILL_AFTER')")
                .getSingleResult()).longValue());
    }

    private static int runInTransaction(int batchSize, List<String> warnings) {
        return capture(MetadataNumberBackfillUtil.class, Level.WARN, warnings,
                () -> inTransaction(() -> MetadataNumberBackfillUtil.backfillNumbers(batchSize)));
    }

    private static <T> T capture(Class<?> source, Level level, List<String> messages, Supplier<T> work) {
        AppenderSkeleton appender = new AppenderSkeleton() {
            @Override
            protected void append(LoggingEvent event) {
                if (event.getLevel().isGreaterOrEqual(level)) {
                    messages.add(event.getRenderedMessage());
                }
            }

            @Override
            public void close() {
            }

            @Override
            public boolean requiresLayout() {
                return false;
            }
        };
        Logger logger = Logger.getLogger(source);
        logger.addAppender(appender);
        try {
            return work.get();
        } finally {
            logger.removeAppender(appender);
        }
    }

    private static <T> T inTransaction(Supplier<T> work) {
        AtomicReference<T> result = new AtomicReference<>();
        TransactionUtil.handle(() -> result.set(work.get()));
        return result.get();
    }

    /** Stores a value the way a version without the number column did. */
    private void insert(String id, String definitionId, String value) {
        sql("insert into T_DOCUMENT_METADATA (DME_ID_C, DME_IDDOCUMENT_C, DME_IDMETADATA_C, DME_VALUE_C) values ('"
                + id + "', '" + documentId + "', '" + definitionId + "', " + (value == null ? "null" : "'" + value + "'") + ")");
    }

    private static Double number(String id) {
        return inTransaction(() -> (Double) ThreadLocalContext.get().getEntityManager()
                .createNativeQuery("select DME_NUMBER_N from T_DOCUMENT_METADATA where DME_ID_C = :id")
                .setParameter("id", id)
                .getSingleResult());
    }

    private static void sql(String statement) {
        ThreadLocalContext.get().getEntityManager().createNativeQuery(statement).executeUpdate();
    }

    private static String createDefinition(MetadataType type) {
        Metadata metadata = new Metadata();
        metadata.setName("backfill-" + type.name());
        metadata.setType(type);
        return new MetadataDao().create(metadata, "admin");
    }
}
