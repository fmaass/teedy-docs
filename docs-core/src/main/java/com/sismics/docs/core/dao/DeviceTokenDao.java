package com.sismics.docs.core.dao;

import com.sismics.docs.core.model.jpa.DeviceToken;
import com.sismics.docs.core.util.DeviceTokenUtil;
import com.sismics.util.context.ThreadLocalContext;

import jakarta.persistence.EntityManager;
import jakarta.persistence.Query;
import java.util.Date;
import java.util.List;
import java.util.UUID;

/**
 * Device token DAO.
 */
public class DeviceTokenDao {
    /**
     * Creates a new device token. The caller stores only the hash of the token in it.
     *
     * @param deviceToken Device token to persist
     * @return Generated ID
     */
    public String create(DeviceToken deviceToken) {
        deviceToken.setId(UUID.randomUUID().toString());
        deviceToken.setCreateDate(new Date());
        ThreadLocalContext.get().getEntityManager().persist(deviceToken);
        return deviceToken.getId();
    }

    /**
     * Finds a token that is not revoked by its hash. Whether it has expired is for the caller to check.
     *
     * @param tokenHash SHA-256 of the token, in hex
     * @return Device token or null
     */
    public DeviceToken getByTokenHash(String tokenHash) {
        return ThreadLocalContext.get().getEntityManager()
                .createQuery("select t from DeviceToken t where t.tokenHash = :hash and t.deleteDate is null", DeviceToken.class)
                .setParameter("hash", tokenHash)
                .getResultStream().findFirst().orElse(null);
    }

    /**
     * Lists the tokens of a user that are not revoked, newest first. The list can contain expired ones.
     *
     * @param userId User ID
     * @return Device tokens
     */
    public List<DeviceToken> getByUserId(String userId) {
        return ThreadLocalContext.get().getEntityManager()
                .createQuery("select t from DeviceToken t where t.userId = :userId and t.deleteDate is null"
                        + " order by t.createDate desc", DeviceToken.class)
                .setParameter("userId", userId)
                .getResultList();
    }

    /**
     * Revokes a token.
     *
     * @param id Device token ID
     * @param userId Owner
     * @return False when the user has no such token, or it is revoked already
     */
    public boolean delete(String id, String userId) {
        return ThreadLocalContext.get().getEntityManager()
                .createQuery("update DeviceToken t set t.deleteDate = :now"
                        + " where t.id = :id and t.userId = :userId and t.deleteDate is null")
                .setParameter("now", new Date())
                .setParameter("id", id)
                .setParameter("userId", userId)
                .executeUpdate() > 0;
    }

    /**
     * Revokes all tokens of a user.
     *
     * @param userId User ID
     * @return Number of tokens revoked
     */
    public int deleteAllByUserId(String userId) {
        return ThreadLocalContext.get().getEntityManager()
                .createQuery("update DeviceToken t set t.deleteDate = :now"
                        + " where t.userId = :userId and t.deleteDate is null")
                .setParameter("now", new Date())
                .setParameter("userId", userId)
                .executeUpdate();
    }

    /**
     * Stores when a token was used, unless the stored date is at most a minute older, or the token has been
     * revoked or has expired since. One statement decides all of that, so of several requests that end
     * together one writes, and none brings back a token that has ended.
     *
     * @param id Device token ID
     * @param usedDate Time of the use
     * @param externalOrigin True if an external identity provider owns the account
     * @param lifetime Session lifetime in milliseconds
     * @param now Time of this write, at which the token must still be valid
     * @return Number of rows written, 0 or 1
     */
    public int updateLastUsedDate(String id, Date usedDate, boolean externalOrigin, long lifetime, Date now) {
        // The same rule as DeviceTokenUtil.isExpired, seen from now: a date this old or older has expired
        String sql = "update T_DEVICE_TOKEN set DTK_LASTUSEDDATE_D = :usedDate"
                + " where DTK_ID_C = :id and DTK_DELETEDATE_D is null"
                + " and (DTK_LASTUSEDDATE_D is null or DTK_LASTUSEDDATE_D < :cutoff)"
                + " and coalesce(DTK_LASTUSEDDATE_D, DTK_CREATEDATE_D) > :expired";
        if (externalOrigin) {
            sql += " and DTK_SIGNINDATE_D > :expired";
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery(sql);
        q.setParameter("usedDate", usedDate);
        q.setParameter("id", id);
        q.setParameter("cutoff", new Date(usedDate.getTime() - DeviceTokenUtil.LAST_USED_PRECISION_MS));
        q.setParameter("expired", new Date(now.getTime() - lifetime));
        return q.executeUpdate();
    }
}
