package com.sismics.docs.core.dao;

import com.sismics.BaseTest;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.DocumentType;
import com.sismics.docs.core.model.jpa.DocumentTypeMetadata;
import com.sismics.docs.core.model.jpa.Metadata;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.constant.MetadataType;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.jpa.EMF;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;

import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * A document that takes a type while the type is being deleted must win: the deletion waits for it, then
 * counts it and refuses.
 *
 * <p>The order is enforced by the database. The assignment holds a lock on the type until it commits, and
 * the test waits until the deletion is reported as blocked, so nothing depends on timing.</p>
 */
public class TestDocumentTypeDeleteRace extends BaseTest {
    private static EntityManager em() {
        return ThreadLocalContext.get().getEntityManager();
    }

    private static long count(String sql, String id) {
        long[] result = new long[1];
        TransactionUtil.handle(() -> result[0] = ((Number) em().createNativeQuery(sql)
                .setParameter("id", id).getSingleResult()).longValue());
        return result[0];
    }

    private static void await(CountDownLatch latch) {
        try {
            Assertions.assertTrue(latch.await(30, TimeUnit.SECONDS), "the other transaction must get this far");
        } catch (InterruptedException e) {
            throw new IllegalStateException(e);
        }
    }

    /** The assignment locks the type first, as {@link DocumentTypeDao#getByIdForUpdate} asks for. */
    @Test
    public void testTheDeletionWaitsForAnAssignmentHoldingTheType() throws Exception {
        assertTheAssignmentWins(true);
    }

    /** On PostgreSQL the foreign key takes the lock even when the assignment forgets to. */
    @Test
    public void testTheDeletionWaitsForAnAssignmentWithoutALock() throws Exception {
        Assumptions.assumeTrue(EMF.isDriverPostgresql(), "H2 takes no lock for a foreign key");
        assertTheAssignmentWins(false);
    }

    private static void assertTheAssignmentWins(boolean lockFirst) throws Exception {
        String[] ids = new String[2];
        TransactionUtil.handle(() -> {
            User user = new User();
            user.setUsername("typerace" + UUID.randomUUID());
            user.setPassword("12345678");
            user.setEmail("e@docs.com");
            user.setRoleId("admin");
            user.setStorageQuota(100_000L);
            String userId;
            try {
                userId = new UserDao().create(user, "admin");
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
            Document document = new Document();
            document.setUserId(userId);
            document.setLanguage("eng");
            document.setTitle("Raced");
            document.setCreateDate(new Date());
            ids[0] = new DocumentDao().create(document, userId);

            String metadataId = new MetadataDao().create(
                    new Metadata().setName("Raced").setType(MetadataType.STRING), userId);
            ids[1] = new DocumentTypeDao().create(new DocumentType().setName("Raced"), userId);
            new DocumentTypeDao().replaceMetadata(ids[1],
                    List.of(new DocumentTypeMetadata().setMetadataId(metadataId)));
        });
        String documentId = ids[0];
        String typeId = ids[1];

        CountDownLatch assigned = new CountDownLatch(1);
        CountDownLatch deletionBlocked = new CountDownLatch(1);
        CompletableFuture<Void> assignment = CompletableFuture.runAsync(() -> TransactionUtil.handle(() -> {
            if (lockFirst) {
                Assertions.assertNotNull(new DocumentTypeDao().getByIdForUpdate(typeId));
            }
            em().createNativeQuery("update T_DOCUMENT set DOC_IDTYPE_C = :type where DOC_ID_C = :id")
                    .setParameter("type", typeId).setParameter("id", documentId).executeUpdate();
            assigned.countDown();
            await(deletionBlocked);
        }));
        await(assigned);

        long[] refusal = { -1 };
        CompletableFuture<Void> deletion = CompletableFuture.runAsync(() -> TransactionUtil.handle(() -> {
            if (!EMF.isDriverPostgresql()) {
                // The default of one second is too short for a busy machine
                em().createNativeQuery("SET LOCK_TIMEOUT 30000").executeUpdate();
            }
            refusal[0] = new DocumentTypeDao().delete(typeId, "admin").orElse(-1);
        }));

        String blocked = EMF.isDriverPostgresql()
                ? "select count(*) from pg_stat_activity where cast(:id as varchar) is not null"
                        + " and datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0"
                : "select count(*) from information_schema.sessions where cast(:id as varchar) is not null"
                        + " and blocker_id is not null";
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (count(blocked, typeId) == 0) {
            Assertions.assertFalse(deletion.isDone(), "the deletion must wait for the assignment");
            Assertions.assertTrue(System.nanoTime() < deadline, "the deletion never reached the type's row");
            Thread.onSpinWait();
        }
        deletionBlocked.countDown();
        assignment.get(30, TimeUnit.SECONDS);
        deletion.get(30, TimeUnit.SECONDS);

        Assertions.assertEquals(1, refusal[0], "the refusal carries the count of the document that came in between");
        Assertions.assertEquals(1, count("select count(*) from T_DOCUMENT_TYPE where DTY_ID_C = :id", typeId));
        Assertions.assertEquals(1, count(
                "select count(*) from T_DOCUMENT_TYPE_METADATA where DTM_IDTYPE_C = :id", typeId),
                "a refused deletion keeps the links");
        Assertions.assertEquals(0, count("select count(*) from T_AUDIT_LOG where LOG_IDENTITY_C = :id"
                + " and LOG_TYPE_C = 'DELETE'", typeId), "a refused deletion is not recorded as one");
    }
}
