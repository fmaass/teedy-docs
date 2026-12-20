package com.sismics.docs.core.dao;

import com.sismics.BaseTest;
import com.sismics.docs.core.model.jpa.DeviceToken;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.util.DeviceTokenUtil;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * Tests of the device token rows, in committed transactions, on H2 and on PostgreSQL. Every user gets a
 * name of its own, because the rows stay in the shared test database.
 */
public class TestDeviceTokenDao extends BaseTest {
    private static final long MINUTE = 60_000;
    private static final long LIFETIME = 90L * 24 * 3600 * 1000;

    /** Whole seconds, so that no database rounds the dates. */
    private final long now = System.currentTimeMillis() / 1000 * 1000;

    private Date ago(long millis) {
        return new Date(now - millis);
    }

    private String createUser() {
        String[] id = new String[1];
        TransactionUtil.handle(() -> {
            User user = new User();
            user.setUsername("device_" + UUID.randomUUID());
            user.setPassword("12345678");
            user.setEmail("device@docs.com");
            user.setRoleId("user");
            user.setStorageQuota(100_000L);
            try {
                id[0] = new UserDao().create(user, "admin");
            } catch (Exception e) {
                throw new RuntimeException(e);
            }
        });
        return id[0];
    }

    /** Stores a token. The customizer runs on the managed row, so it can also set the dates. */
    private DeviceToken createToken(String userId, Consumer<DeviceToken> customizer) {
        DeviceToken token = new DeviceToken();
        token.setUserId(userId);
        token.setName("Phone");
        token.setPlatform("ios");
        token.setTokenHash("hash-" + UUID.randomUUID());
        token.setPrefix("tddev_012345");
        token.setSignInDate(new Date(now));
        token.setCredentialEpoch(0L);
        TransactionUtil.handle(() -> {
            new DeviceTokenDao().create(token);
            customizer.accept(token);
        });
        return token;
    }

    private DeviceToken createToken(String userId) {
        return createToken(userId, token -> { });
    }

    private DeviceToken row(String id) {
        DeviceToken[] row = new DeviceToken[1];
        TransactionUtil.handle(() -> row[0] = ThreadLocalContext.get().getEntityManager().find(DeviceToken.class, id));
        return row[0];
    }

    private void assertLastUsed(Date expected, DeviceToken token) {
        Date actual = row(token.getId()).getLastUsedDate();
        Assertions.assertEquals(expected == null ? null : expected.getTime(), actual == null ? null : actual.getTime());
    }

    private int writeLastUsed(DeviceToken token, Date usedDate, Date writeDate, boolean externalOrigin) {
        int[] rows = new int[1];
        TransactionUtil.handle(() -> rows[0] = new DeviceTokenDao()
                .updateLastUsedDate(token.getId(), usedDate, externalOrigin, LIFETIME, writeDate));
        return rows[0];
    }

    private int writeLastUsed(DeviceToken token, Date usedDate) {
        return writeLastUsed(token, usedDate, usedDate, false);
    }

    @Test
    public void aTokenIsFoundByItsHashUntilItIsDeleted() {
        DeviceToken token = createToken(createUser());
        TransactionUtil.handle(() -> {
            DeviceTokenDao dao = new DeviceTokenDao();
            Assertions.assertEquals(token.getId(), dao.getByTokenHash(token.getTokenHash()).getId());
            Assertions.assertNull(dao.getByTokenHash("unknown"));
            Assertions.assertTrue(dao.delete(token.getId(), token.getUserId()));
        });
        TransactionUtil.handle(() -> Assertions.assertNull(new DeviceTokenDao().getByTokenHash(token.getTokenHash())));
        Assertions.assertNotNull(row(token.getId()).getDeleteDate(), "the row stays, marked as deleted");
    }

    @Test
    public void onlyTheOwnerCanDeleteATokenAndOnlyOnce() {
        String owner = createUser();
        String other = createUser();
        DeviceToken token = createToken(owner);
        DeviceToken second = createToken(owner);

        TransactionUtil.handle(() -> {
            DeviceTokenDao dao = new DeviceTokenDao();
            Assertions.assertFalse(dao.delete(token.getId(), other), "not the owner");
            Assertions.assertTrue(dao.delete(token.getId(), owner));
            Assertions.assertFalse(dao.delete(token.getId(), owner), "already deleted");
        });
        Assertions.assertNull(row(second.getId()).getDeleteDate());
    }

    @Test
    public void tokensAreListedPerUserNewestFirst() {
        String user = createUser();
        DeviceToken older = createToken(user, token -> token.setCreateDate(ago(2 * MINUTE)));
        DeviceToken newer = createToken(user, token -> token.setCreateDate(ago(MINUTE)));
        createToken(user, token -> token.setDeleteDate(ago(0)));
        createToken(createUser());

        List<String> ids = new ArrayList<>();
        TransactionUtil.handle(() -> new DeviceTokenDao().getByUserId(user).forEach(token -> ids.add(token.getId())));
        Assertions.assertEquals(List.of(newer.getId(), older.getId()), ids);
    }

    @Test
    public void deletingAllTokensOfAUserSparesOtherUsers() {
        String user = createUser();
        DeviceToken first = createToken(user);
        DeviceToken second = createToken(user);
        DeviceToken foreign = createToken(createUser());

        TransactionUtil.handle(() -> Assertions.assertEquals(2, new DeviceTokenDao().deleteAllByUserId(user)));
        Assertions.assertNotNull(row(first.getId()).getDeleteDate());
        Assertions.assertNotNull(row(second.getId()).getDeleteDate());
        Assertions.assertNull(row(foreign.getId()).getDeleteDate());
    }

    @Test
    public void lastUsedIsWrittenOnlyWhenMoreThanAMinuteOlder() {
        DeviceToken token = createToken(createUser(), created -> created.setCreateDate(ago(60 * MINUTE)));

        Assertions.assertEquals(1, writeLastUsed(token, ago(30 * MINUTE)), "never used before");
        Assertions.assertEquals(0, writeLastUsed(token, ago(29 * MINUTE)), "exactly a minute later");
        assertLastUsed(ago(30 * MINUTE), token);
        Assertions.assertEquals(1, writeLastUsed(token, ago(29 * MINUTE - 1)));
        assertLastUsed(ago(29 * MINUTE - 1), token);
    }

    @Test
    public void aLateWriteDoesNotMoveTheDateBack() {
        DeviceToken token = createToken(createUser(), created -> created.setLastUsedDate(ago(MINUTE)));

        Assertions.assertEquals(0, writeLastUsed(token, ago(10 * MINUTE), ago(0), false));
        assertLastUsed(ago(MINUTE), token);
    }

    @Test
    public void aLateWriteDoesNotTouchADeletedToken() {
        DeviceToken token = createToken(createUser(), created -> created.setDeleteDate(ago(MINUTE)));

        Assertions.assertEquals(0, writeLastUsed(token, ago(2 * MINUTE), ago(0), false));
        assertLastUsed(null, token);
        Assertions.assertNotNull(row(token.getId()).getDeleteDate());
    }

    @Test
    public void aLateWriteDoesNotReviveATokenThatBecameIdleMeanwhile() {
        String user = createUser();
        // The request started ten minutes ago; the tokens reached their limit at the moment of the write.
        Date started = ago(10 * MINUTE);
        DeviceToken unused = createToken(user, token -> token.setCreateDate(ago(LIFETIME)));
        DeviceToken idle = createToken(user, token -> {
            token.setCreateDate(ago(2 * LIFETIME));
            token.setLastUsedDate(ago(LIFETIME));
        });
        DeviceToken alive = createToken(user, token -> token.setCreateDate(ago(LIFETIME - 1000)));

        Assertions.assertEquals(0, writeLastUsed(unused, started, ago(0), false), "never used");
        Assertions.assertEquals(0, writeLastUsed(idle, started, ago(0), false), "idle");
        assertLastUsed(null, unused);
        assertLastUsed(ago(LIFETIME), idle);
        Assertions.assertEquals(1, writeLastUsed(alive, started, ago(0), false), "a second before the limit");
    }

    @Test
    public void aLateWriteDoesNotReviveAnExternalAccountWhoseSignInExpiredMeanwhile() {
        DeviceToken token = createToken(createUser(), created -> created.setSignInDate(ago(LIFETIME)));
        Date started = ago(10 * MINUTE);

        Assertions.assertEquals(0, writeLastUsed(token, started, ago(0), true), "external account");
        assertLastUsed(null, token);
        Assertions.assertEquals(1, writeLastUsed(token, started, ago(0), false), "a local account has no such limit");
    }

    @Test
    public void aUseWritesItsOwnRowOnly() {
        String user = createUser();
        DeviceToken used = createToken(user);
        DeviceToken sameUser = createToken(user);
        DeviceToken otherUser = createToken(createUser());

        Assertions.assertEquals(1, writeLastUsed(used, ago(0)), "affected rows");
        assertLastUsed(ago(0), used);
        assertLastUsed(null, sameUser);
        assertLastUsed(null, otherUser);
    }

    @Test
    public void twentyConcurrentUsesWriteOnceAndTouchNoOtherRow() throws Exception {
        String user = createUser();
        DeviceToken used = createToken(user);
        Date earlier = ago(30 * MINUTE);
        DeviceToken sameUser = createToken(user, token -> token.setLastUsedDate(earlier));
        DeviceToken otherUser = createToken(createUser(), token -> token.setLastUsedDate(earlier));
        Date expiredUse = ago(LIFETIME + MINUTE);
        DeviceToken expired = createToken(user, token -> {
            token.setCreateDate(ago(2 * LIFETIME));
            token.setLastUsedDate(expiredUse);
        });

        int threads = 20;
        CyclicBarrier barrier = new CyclicBarrier(threads);
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        int written = 0;
        try {
            List<Future<Integer>> results = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                Date usedDate = new Date(now + i);
                results.add(pool.submit(() -> {
                    barrier.await(30, TimeUnit.SECONDS);
                    return writeLastUsed(used, usedDate);
                }));
            }
            for (Future<Integer> result : results) {
                written += result.get(60, TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }

        Assertions.assertEquals(1, written, "the affected rows of all twenty updates together");
        Assertions.assertNotNull(row(used.getId()).getLastUsedDate());
        assertLastUsed(earlier, sameUser);
        assertLastUsed(earlier, otherUser);
        assertLastUsed(expiredUse, expired);
    }

    @Test
    public void aUseIsRecordedAfterTheCommitOnly() {
        DeviceToken token = createToken(createUser());
        Date used = new Date(now);

        Assertions.assertThrows(IllegalStateException.class, () -> TransactionUtil.handle(() -> {
            DeviceTokenUtil.recordUse(token, false, LIFETIME, used);
            throw new IllegalStateException("the request fails");
        }));
        assertLastUsed(null, token);

        TransactionUtil.handle(() -> DeviceTokenUtil.recordUse(token, false, LIFETIME, used));
        assertLastUsed(used, token);
    }

    @Test
    public void aUseIsNotRecordedOnATokenRevokedOrExpiredDuringTheRequest() {
        String user = createUser();
        Date used = new Date(now);

        DeviceToken revoked = createToken(user);
        TransactionUtil.handle(() -> {
            DeviceTokenUtil.recordUse(revoked, false, LIFETIME, used);
            new DeviceTokenDao().delete(revoked.getId(), user);
        });
        assertLastUsed(null, revoked);
        Assertions.assertNotNull(row(revoked.getId()).getDeleteDate());

        DeviceToken expired = createToken(user);
        TransactionUtil.handle(() -> {
            DeviceTokenUtil.recordUse(expired, false, LIFETIME, used);
            ThreadLocalContext.get().getEntityManager()
                    .createNativeQuery("update T_DEVICE_TOKEN set DTK_CREATEDATE_D = :date where DTK_ID_C = :id")
                    .setParameter("date", ago(LIFETIME)).setParameter("id", expired.getId()).executeUpdate();
        });
        assertLastUsed(null, expired);
    }

    @Test
    public void deletingAUserLeavesNoActiveTokenAndNoCode() {
        String user = createUser();
        String other = createUser();
        DeviceToken token = createToken(user);
        DeviceToken foreign = createToken(other);
        insertCode(user);
        insertCode(other);

        TransactionUtil.handle(() -> {
            User departing = new UserDao().getById(user);
            new UserDao().delete(departing.getUsername(), user);
        });

        Assertions.assertNotNull(row(token.getId()).getDeleteDate());
        Assertions.assertEquals(0, codeCount(user));
        Assertions.assertNull(row(foreign.getId()).getDeleteDate());
        Assertions.assertEquals(1, codeCount(other));
    }

    private void insertCode(String userId) {
        TransactionUtil.handle(() -> {
            EntityManager em = ThreadLocalContext.get().getEntityManager();
            em.createNativeQuery("insert into T_DEVICE_CODE (DCD_ID_C, DCD_CODEHASH_C, DCD_IDUSER_C, DCD_CHALLENGE_C,"
                            + " DCD_REDIRECTURI_C, DCD_SIGNINDATE_D, DCD_CREATEDATE_D, DCD_CREDENTIALEPOCH_N)"
                            + " values (:id, :hash, :userId, 'challenge', 'org.example.app:/signin', :date, :date, 0)")
                    .setParameter("id", UUID.randomUUID().toString())
                    .setParameter("hash", "hash-" + UUID.randomUUID())
                    .setParameter("userId", userId)
                    .setParameter("date", new Date(now))
                    .executeUpdate();
        });
    }

    private long codeCount(String userId) {
        long[] count = new long[1];
        TransactionUtil.handle(() -> count[0] = ((Number) ThreadLocalContext.get().getEntityManager()
                .createNativeQuery("select count(*) from T_DEVICE_CODE where DCD_IDUSER_C = :userId")
                .setParameter("userId", userId).getSingleResult()).longValue());
        return count[0];
    }
}
