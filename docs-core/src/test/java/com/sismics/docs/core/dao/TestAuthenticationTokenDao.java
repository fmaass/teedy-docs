package com.sismics.docs.core.dao;

import com.sismics.docs.BaseTransactionalTest;
import com.sismics.docs.core.model.jpa.AuthenticationToken;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.util.context.ThreadLocalContext;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.Date;

/**
 * Unit tests for the explicit token-revocation primitives introduced for the recovery/rotation matrix.
 */
public class TestAuthenticationTokenDao extends BaseTransactionalTest {

    private String createToken(AuthenticationTokenDao dao, String userId) {
        // The credential-epoch stamp column is NOT NULL (migration 055); a directly-minted test token must
        // carry a stamp. This suite exercises the revocation primitives, not the epoch, so 0 is incidental.
        return dao.create(new AuthenticationToken().setUserId(userId).setLongLasted(false).setCredentialEpoch(0L));
    }

    @Test
    public void deleteAllByUserIdRevokesEveryToken() throws Exception {
        User user = createUser("tok_all");
        AuthenticationTokenDao dao = new AuthenticationTokenDao();
        createToken(dao, user.getId());
        createToken(dao, user.getId());
        createToken(dao, user.getId());
        ThreadLocalContext.get().getEntityManager().flush();

        int deleted = dao.deleteAllByUserId(user.getId());
        Assertions.assertEquals(3, deleted);
        Assertions.assertTrue(dao.getByUserId(user.getId()).isEmpty());
    }

    @Test
    public void deleteAllExceptTokenKeepsOnlyTheCurrentSession() throws Exception {
        User user = createUser("tok_keep");
        AuthenticationTokenDao dao = new AuthenticationTokenDao();
        String keep = createToken(dao, user.getId());
        createToken(dao, user.getId());
        createToken(dao, user.getId());
        ThreadLocalContext.get().getEntityManager().flush();

        int deleted = dao.deleteAllExceptToken(user.getId(), keep);
        Assertions.assertEquals(2, deleted);
        Assertions.assertEquals(1, dao.getByUserId(user.getId()).size());
        Assertions.assertNotNull(dao.get(keep));
    }

    /** Stores a session with the given dates, renews it and returns its row. */
    private AuthenticationToken renew(String username, Date creationDate, Date signInDate, Date renewalDate) throws Exception {
        User user = createUser(username);
        AuthenticationTokenDao dao = new AuthenticationTokenDao();
        AuthenticationToken stored = new AuthenticationToken()
                .setUserId(user.getId()).setLongLasted(true).setCredentialEpoch(0L).setSignInDate(signInDate);
        dao.create(stored);
        stored.setCreationDate(creationDate);

        // A copy, because the renewal gets a token that is no longer attached
        dao.updateCreationDate(new AuthenticationToken().setId(stored.getId()).setCreationDate(renewalDate));
        return dao.get(stored.getId());
    }

    @Test
    public void aRenewalKeepsTheOldCreationDateAsTheMissingSignInDate() throws Exception {
        Date creationDate = new Date(1_700_000_000_000L);
        Date renewalDate = new Date(1_800_000_000_000L);
        AuthenticationToken renewed = renew("tok_renew_legacy", creationDate, null, renewalDate);

        Assertions.assertEquals(renewalDate, renewed.getCreationDate());
        Assertions.assertEquals(creationDate, renewed.getSignInDate(), "the sign-in date");
    }

    @Test
    public void aRenewalKeepsTheSignInDate() throws Exception {
        Date signInDate = new Date(1_600_000_000_000L);
        Date renewalDate = new Date(1_800_000_000_000L);
        AuthenticationToken renewed =
                renew("tok_renew", new Date(1_700_000_000_000L), signInDate, renewalDate);

        Assertions.assertEquals(renewalDate, renewed.getCreationDate());
        Assertions.assertEquals(signInDate, renewed.getSignInDate());
    }

    @Test
    public void deleteAllExceptTokenRejectsNullKeepId() throws Exception {
        User user = createUser("tok_null");
        AuthenticationTokenDao dao = new AuthenticationTokenDao();
        createToken(dao, user.getId());
        ThreadLocalContext.get().getEntityManager().flush();

        // A null keepId would delete nothing (a.id != null matches no rows) — the opposite of the intent.
        Assertions.assertThrows(IllegalArgumentException.class,
                () -> dao.deleteAllExceptToken(user.getId(), null));
    }
}
