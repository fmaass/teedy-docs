package com.sismics.util.jpa;

import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.TagMatchRuleDao;
import com.sismics.docs.core.listener.async.FileProcessingAsyncListener;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.Tag;
import com.sismics.docs.core.model.jpa.TagMatchRule;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.EntityTransaction;
import jakarta.persistence.Persistence;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.Date;
import java.util.List;
import java.util.Properties;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * The PostgreSQL half of {@code TestAutoTagAfterTagMerge}: a file's auto-tagging pass that
 * matched a rule before a tag merge took its tag must wait for that merge and link the merge
 * target. Only PostgreSQL shows the hazard — a link insert's foreign-key check waits out the
 * merge's lock and then accepts the merged-away row, which still exists soft-deleted.
 *
 * <p>Skipped automatically when Docker is unavailable (mirrors TestTitleSearchCollationPostgres).
 */
@Testcontainers(disabledWithoutDocker = true)
public class TestAutoTagAfterTagMergePostgres {
    @Container
    private static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>("postgres:17");

    private static EntityManagerFactory emf;

    @BeforeAll
    public static void bootSchema() throws Exception {
        try (Connection connection = jdbc()) {
            connection.setAutoCommit(false);
            DbOpenHelper helper = new DbOpenHelper(connection) {
                @Override
                public void onCreate() throws Exception {
                    executeAllScript(0);
                }

                @Override
                public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                    for (int version = oldVersion + 1; version <= newVersion; version++) {
                        executeAllScript(version);
                    }
                }
            };
            helper.open();
            Assertions.assertTrue(helper.getExceptions().isEmpty(),
                    "migrations must run cleanly on Postgres before the test");
            connection.commit();
        }

        Properties props = new Properties();
        props.put("hibernate.connection.driver_class", "org.postgresql.Driver");
        props.put("hibernate.dialect", "org.hibernate.dialect.PostgreSQLDialect");
        props.put("hibernate.connection.url", POSTGRES.getJdbcUrl());
        props.put("hibernate.connection.username", POSTGRES.getUsername());
        props.put("hibernate.connection.password", POSTGRES.getPassword());
        props.put("hibernate.hbm2ddl.auto", "");
        props.put("hibernate.show_sql", "false");
        emf = Persistence.createEntityManagerFactory("transactions-optional", props);
    }

    @AfterAll
    public static void closeEmf() {
        if (emf != null) {
            emf.close();
        }
    }

    @Test
    public void aPassWaitingOnAMergeLinksTheMergeTarget() throws Exception {
        String sourceId = inCommittedTransaction(() -> createTag("pg-merge-source"));
        String targetId = inCommittedTransaction(() -> createTag("pg-merge-target"));
        String docId = inCommittedTransaction(TestAutoTagAfterTagMergePostgres::createDocument);
        TagMatchRule rule = inCommittedTransaction(() -> {
            TagMatchRule r = new TagMatchRule();
            r.setTagId(sourceId);
            r.setRuleType("TITLE_REGEX");
            r.setPattern("invoice");
            r.setEnabled(true);
            r.setOrder(0);
            new TagMatchRuleDao().create(r);
            return r;
        });

        // The merge, holding its tag locks with the rule moved and the source deleted, not committed yet.
        EntityManager mergeEm = emf.createEntityManager();
        ThreadLocalContext.get().setEntityManager(mergeEm);
        EntityTransaction mergeTx = mergeEm.getTransaction();
        mergeTx.begin();
        new TagDao().lockForMerge(List.of(sourceId, targetId));
        new TagMatchRuleDao().repointTag(sourceId, targetId);
        new TagDao().delete(sourceId, "admin");
        mergeEm.flush();
        ThreadLocalContext.get().setEntityManager(null);

        // The pass already matched the rule as it was read before the merge.
        CompletableFuture<Integer> pass = CompletableFuture.supplyAsync(() -> inCommittedTransaction(() -> {
            new DocumentDao().lockByIdForUpdate(docId);
            return FileProcessingAsyncListener.applyMatchedRules(docId, List.of(rule));
        }));

        boolean waited = waitForBlockedSession();
        mergeTx.commit();
        mergeEm.close();
        int added = pass.get(30, TimeUnit.SECONDS);

        Assertions.assertTrue(waited, "the pass must wait for the merge's tag locks");
        Assertions.assertEquals(1, added);
        Assertions.assertEquals(List.of(targetId), inCommittedTransaction(() -> liveTagIds(docId)));
    }

    private static boolean waitForBlockedSession() throws Exception {
        try (Connection connection = jdbc(); Statement statement = connection.createStatement()) {
            long deadline = System.currentTimeMillis() + 10_000;
            while (System.currentTimeMillis() < deadline) {
                try (ResultSet rs = statement.executeQuery("select count(*) from pg_locks where not granted")) {
                    rs.next();
                    if (rs.getInt(1) > 0) {
                        return true;
                    }
                }
                Thread.sleep(50);
            }
            return false;
        }
    }

    private static Connection jdbc() throws Exception {
        return DriverManager.getConnection(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static <T> T inCommittedTransaction(Supplier<T> body) {
        EntityManager em = emf.createEntityManager();
        ThreadLocalContext.get().setEntityManager(em);
        EntityTransaction tx = em.getTransaction();
        tx.begin();
        try {
            T result = body.get();
            tx.commit();
            return result;
        } finally {
            if (tx.isActive()) {
                tx.rollback();
            }
            em.close();
            ThreadLocalContext.get().setEntityManager(null);
        }
    }

    private static String createTag(String name) {
        Tag tag = new Tag();
        tag.setName(name);
        tag.setColor("#3a87ad");
        tag.setUserId("admin");
        return new TagDao().create(tag, "admin");
    }

    private static String createDocument() {
        Document document = new Document();
        document.setUserId("admin");
        document.setLanguage("eng");
        document.setTitle("invoice 2026");
        document.setCreateDate(new Date());
        return new DocumentDao().create(document, "admin");
    }

    @SuppressWarnings("unchecked")
    private static List<String> liveTagIds(String docId) {
        return ThreadLocalContext.get().getEntityManager()
                .createQuery("select dt.tagId from DocumentTag dt where dt.documentId = :d and dt.deleteDate is null")
                .setParameter("d", docId)
                .getResultList();
    }
}
