package com.sismics.docs.core.util;

import com.sismics.docs.core.dao.DeviceTokenDao;
import com.sismics.docs.core.model.jpa.DeviceToken;
import com.sismics.util.context.ThreadLocalContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.security.SecureRandom;
import java.util.Date;
import java.util.HexFormat;
import java.util.regex.Pattern;

/**
 * Format, age limits and use of device tokens.
 */
public final class DeviceTokenUtil {
    private static final Logger log = LoggerFactory.getLogger(DeviceTokenUtil.class);

    /**
     * What every device token starts with.
     */
    public static final String TOKEN_PREFIX = "tddev_";

    /**
     * The last use is stored again only when it is more than this much later than the stored one.
     */
    public static final long LAST_USED_PRECISION_MS = 60_000;

    private static final int RANDOM_BYTES = 32;
    private static final Pattern FORMAT = Pattern.compile(TOKEN_PREFIX + "[0-9a-f]{" + 2 * RANDOM_BYTES + "}");
    private static final SecureRandom SECURE_RANDOM = new SecureRandom();

    private DeviceTokenUtil() {
        // Utility class
    }

    /**
     * Generates the value a device sends. It is to be shown once and stored only as a hash.
     *
     * @return New token
     */
    public static String generateToken() {
        byte[] bytes = new byte[RANDOM_BYTES];
        SECURE_RANDOM.nextBytes(bytes);
        return TOKEN_PREFIX + HexFormat.of().formatHex(bytes);
    }

    public static boolean isWellFormed(String token) {
        return FORMAT.matcher(token).matches();
    }

    /**
     * The moment a token expires: one lifetime after its last use, or after its creation while it is unused.
     * The token of an external account also expires one lifetime after the sign-in, whatever its use, because
     * only a sign-in asks the identity provider whether the account still exists.
     *
     * <p>The moment is computed and never stored, so a changed lifetime applies to existing tokens.</p>
     *
     * @param createDate Creation of the token
     * @param lastUsedDate Last stored use, or null
     * @param signInDate Sign-in that led to the token
     * @param externalOrigin True if an external identity provider owns the account
     * @param lifetime Session lifetime in milliseconds
     * @return The first moment at which the token is no longer valid
     */
    public static Date expireDate(Date createDate, Date lastUsedDate, Date signInDate, boolean externalOrigin,
                                  long lifetime) {
        long start = (lastUsedDate == null ? createDate : lastUsedDate).getTime();
        if (externalOrigin) {
            start = Math.min(start, signInDate.getTime());
        }
        return new Date(start + lifetime);
    }

    /**
     * @return True if the token is expired at {@code now}; see {@link #expireDate}
     */
    public static boolean isExpired(Date createDate, Date lastUsedDate, Date signInDate, boolean externalOrigin,
                                    long lifetime, Date now) {
        return now.getTime() >= expireDate(createDate, lastUsedDate, signInDate, externalOrigin, lifetime).getTime();
    }

    /**
     * Records the use of a token when the current transaction has committed, in a transaction of its own. A
     * failure is logged and the use is dropped: like an access event (see {@link AccessRecordingUtil}), it
     * must never fail the request it belongs to.
     *
     * @param token Token as the request read it
     * @param externalOrigin True if an external identity provider owns the account
     * @param lifetime Session lifetime in milliseconds
     * @param usedDate Start of the request
     */
    public static void recordUse(DeviceToken token, boolean externalOrigin, long lifetime, Date usedDate) {
        Date stored = token.getLastUsedDate();
        if (stored != null && stored.getTime() >= usedDate.getTime() - LAST_USED_PRECISION_MS) {
            // The stored date only moves forward, so the update would not write either. This spares most
            // requests a second transaction.
            return;
        }
        String id = token.getId();
        ThreadLocalContext.get().getCompletionRegistry().registerAfterCommit(() -> {
            try {
                TransactionUtil.handle(() ->
                        new DeviceTokenDao().updateLastUsedDate(id, usedDate, externalOrigin, lifetime, new Date()));
            } catch (Exception e) {
                log.warn("Could not record the use of device token {}", id, e);
            }
        });
    }
}
