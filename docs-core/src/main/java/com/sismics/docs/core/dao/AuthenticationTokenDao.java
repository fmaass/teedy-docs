package com.sismics.docs.core.dao;

import com.sismics.docs.core.model.jpa.AuthenticationToken;
import com.sismics.util.context.ThreadLocalContext;

import jakarta.persistence.EntityManager;
import jakarta.persistence.Query;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Date;
import java.util.List;
import java.util.UUID;

/**
 * Authentication token DAO.
 * 
 * @author jtremeaux
 */
public class AuthenticationTokenDao {
    /**
     * Gets an authentication token.
     * 
     * @param id Authentication token ID
     * @return Authentication token
     */
    public AuthenticationToken get(String id) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        return em.find(AuthenticationToken.class, id);
    }

    /**
     * Creates a new authentication token.
     * 
     * @param authenticationToken Authentication token
     * @return Authentication token ID
     */
    public String create(AuthenticationToken authenticationToken) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
            
        authenticationToken.setId(UUID.randomUUID().toString());
        authenticationToken.setCreationDate(new Date());
        em.persist(authenticationToken);
        
        return authenticationToken.getId();
    }

    /**
     * Deletes the authentication token.
     * 
     * @param authenticationTokenId Authentication token ID
     * @throws Exception
     */
    public void delete(String authenticationTokenId) throws Exception {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        AuthenticationToken authenticationToken = em.find(AuthenticationToken.class, authenticationTokenId);
        if (authenticationToken != null) {
            em.remove(authenticationToken);
        } else {
            throw new Exception("Token not found: " + authenticationTokenId);
        }
    }

    /**
     * Deletes old short lived tokens.
     *
     * @param userId User ID
     * @throws Exception
     */
    public void deleteOldSessionToken(String userId) {
        StringBuilder sb = new StringBuilder("delete from T_AUTHENTICATION_TOKEN AS ato ");
        sb.append(" where ato.AUT_IDUSER_C = :userId and ato.AUT_LONGLASTED_B = :longLasted");
        sb.append(" and ato.AUT_LASTCONNECTIONDATE_D < :minDate ");

        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("userId", userId);
        q.setParameter("longLasted", false);
        q.setParameter("minDate", Date.from(Instant.now().minus(1, ChronoUnit.DAYS)));
        q.executeUpdate();
    }

    /**
     * Deletes old short lived tokens.
     *
     * @param id Token id
     * @throws Exception
     */
    public void updateLastConnectionDate(String id) {
        StringBuilder sb = new StringBuilder("update T_AUTHENTICATION_TOKEN ato ");
        sb.append(" set AUT_LASTCONNECTIONDATE_D = :currentDate ");
        sb.append(" where ato.AUT_ID_C = :id");

        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("currentDate", new Date());
        q.setParameter("id", id);
        q.executeUpdate();
    }
    
    /**
     * Updates the creation date of a token (used for token rotation / sliding expiry).
     *
     * <p>The creation date stands for the sign-in date of a session that has none, so the old one becomes its
     * sign-in date here. Both are assigned in one statement, which reads the row as it was before. The given
     * token must therefore not be attached: its new creation date would be flushed first.</p>
     *
     * @param authenticationToken Authentication token with updated creation date
     */
    public void updateCreationDate(AuthenticationToken authenticationToken) {
        StringBuilder sb = new StringBuilder("update T_AUTHENTICATION_TOKEN ato ");
        sb.append(" set AUT_SIGNINDATE_D = coalesce(AUT_SIGNINDATE_D, AUT_CREATIONDATE_D), AUT_CREATIONDATE_D = :creationDate ");
        sb.append(" where ato.AUT_ID_C = :id");

        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("creationDate", authenticationToken.getCreationDate());
        q.setParameter("id", authenticationToken.getId());
        q.executeUpdate();
    }

    /**
     * Returns all authentication tokens of an user.
     * 
     * @param userId
     * @return
     */
    @SuppressWarnings("unchecked")
    public List<AuthenticationToken> getByUserId(String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select a from AuthenticationToken a where a.userId = :userId");
        q.setParameter("userId", userId);
        return q.getResultList();
    }
    
    /**
     * Deletes ALL authentication tokens of a user (every active session is revoked).
     *
     * @param userId User ID
     * @return the number of tokens deleted
     */
    public int deleteAllByUserId(String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("delete AuthenticationToken a where a.userId = :userId");
        q.setParameter("userId", userId);
        return q.executeUpdate();
    }

    /**
     * Deletes all authentication tokens of a user EXCEPT the one to keep (the current session survives; all
     * others are revoked).
     *
     * <p>The token to keep MUST be non-null: a null {@code keepId} makes the {@code a.id != :keepId}
     * predicate match no rows (SQL {@code <> NULL} is never true), so nothing would be deleted — the exact
     * opposite of the intent. Callers that want to revoke everything must use {@link
     * #deleteAllByUserId(String)} instead.</p>
     *
     * @param userId User ID
     * @param keepId Token ID to preserve (never null)
     * @return the number of tokens deleted
     */
    public int deleteAllExceptToken(String userId, String keepId) {
        if (keepId == null) {
            throw new IllegalArgumentException("keepId must not be null; use deleteAllByUserId to revoke every token");
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("delete AuthenticationToken a where a.userId = :userId and a.id != :keepId");
        q.setParameter("userId", userId);
        q.setParameter("keepId", keepId);
        return q.executeUpdate();
    }
}
