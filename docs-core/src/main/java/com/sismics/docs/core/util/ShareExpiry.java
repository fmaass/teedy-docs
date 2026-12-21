package com.sismics.docs.core.util;

import com.sismics.docs.core.constant.PermType;
import com.sismics.docs.core.dao.AclDao;
import com.sismics.docs.core.dao.ShareDao;
import com.sismics.docs.core.event.DocumentUpdatedAsyncEvent;
import com.sismics.docs.core.model.jpa.Acl;
import com.sismics.docs.core.model.jpa.Share;
import com.sismics.util.context.ThreadLocalContext;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;

/**
 * When a share link stops working.
 *
 * <p>A link keeps working through the whole of its last day in the server's time zone. The zone
 * is read at each call, never kept in a constant, so a link follows the zone the server runs in now.</p>
 */
public final class ShareExpiry {
    private ShareExpiry() {
    }

    /**
     * @return Today in the server's time zone: a link whose last day is before it has expired
     */
    public static LocalDate today() {
        return LocalDate.now(ZoneId.systemDefault());
    }

    /**
     * @param lastDay Last day of a link, or null for a link that never expires
     * @return True if the link no longer works
     */
    public static boolean isExpired(LocalDate lastDay) {
        return lastDay != null && lastDay.isBefore(today());
    }

    /** What became of a change of the last day of a link. */
    public enum Outcome { CHANGED, SHARE_NOT_FOUND, DOCUMENT_NOT_WRITABLE }

    /**
     * The result of {@link #changeLastDay}.
     *
     * @param outcome What happened
     * @param share The share, when changed
     * @param acl The ACL of the share, when changed; for a refused change on a document, its source names
     *            the document
     */
    public record Change(Outcome outcome, Share share, Acl acl) {
    }

    /**
     * Sets, changes or removes the last day of a link, expired or not. Only someone who may write the
     * document of the link may do so, the same as for a deletion.
     *
     * @param shareId Share ID
     * @param lastDay New last day, or null for a link that never expires
     * @param targetIdList The caller's own ACL targets, without any share ID
     * @param userId The caller
     * @return What happened
     */
    public static Change changeLastDay(String shareId, LocalDate lastDay, List<String> targetIdList, String userId) {
        AclDao aclDao = new AclDao();
        ShareDao shareDao = new ShareDao();
        List<Acl> aclList = aclDao.getByTargetId(shareId);
        if (aclList.isEmpty() || shareDao.getShare(shareId) == null) {
            return new Change(Outcome.SHARE_NOT_FOUND, null, null);
        }
        Acl acl = aclList.get(0);
        if (!aclDao.checkPermission(acl.getSourceId(), PermType.WRITE, targetIdList)) {
            return new Change(Outcome.DOCUMENT_NOT_WRITABLE, null, acl);
        }
        // A change can bring an expired link back to life, which shares the document again: take the same
        // owner-row lock as a new link, so it cannot slip past an owner deleting their account.
        if (CredentialLifecycleUtil.lockDocumentOwnerForGrant(acl.getSourceId()) == null) {
            return new Change(Outcome.DOCUMENT_NOT_WRITABLE, null, acl);
        }
        if (!shareDao.updateExpiryDate(shareId, lastDay)) {
            return new Change(Outcome.SHARE_NOT_FOUND, null, null);
        }
        Share share = shareDao.getShare(shareId);
        share.setExpiryDate(lastDay);

        DocumentUpdatedAsyncEvent event = new DocumentUpdatedAsyncEvent();
        event.setUserId(userId);
        event.setDocumentId(acl.getSourceId());
        ThreadLocalContext.get().addAsyncEvent(event);
        return new Change(Outcome.CHANGED, share, acl);
    }

    /**
     * Reads a date column of a native query, which the JDBC drivers return as different types.
     *
     * @param value Column value
     * @return The date, or null
     */
    public static LocalDate fromColumn(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof LocalDate localDate) {
            return localDate;
        }
        if (value instanceof java.sql.Date sqlDate) {
            return sqlDate.toLocalDate();
        }
        throw new IllegalArgumentException("Not a date column: " + value.getClass().getName());
    }
}
