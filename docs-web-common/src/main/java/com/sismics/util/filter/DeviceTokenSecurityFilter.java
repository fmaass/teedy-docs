package com.sismics.util.filter;

import com.sismics.docs.core.dao.DeviceTokenDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.model.jpa.DeviceToken;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.util.DeviceTokenUtil;
import com.sismics.docs.core.util.authentication.AuthenticationUtil;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Date;

/**
 * Authenticates the requests of a signed-in device by its token: {@code Authorization: Bearer tddev_<hex>}.
 *
 * <p>Any device token that does not authenticate is answered with 401, also when the user is disabled or has
 * changed the password. An anonymous answer, as for API keys, would hide from the app that it has to sign in
 * again.</p>
 */
public class DeviceTokenSecurityFilter extends SecurityFilter {
    /**
     * How long a device token lasts, in milliseconds: the configured session lifetime.
     */
    public static final long TOKEN_LIFETIME_MS =
            TokenBasedSecurityFilter.resolveSessionLifetimeDays() * 24L * 3600 * 1000;

    @Override
    protected String getMechanism() {
        return MECHANISM_DEVICE_TOKEN;
    }

    @Override
    protected AuthAttempt attempt(HttpServletRequest request) {
        Date now = new Date();
        String rawToken = ApiKeyBasedSecurityFilter.extractBearer(
                request.getHeader("Authorization"), DeviceTokenUtil.TOKEN_PREFIX);
        if (rawToken == null) {
            return AuthAttempt.absent();
        }
        if (!DeviceTokenUtil.isWellFormed(rawToken)) {
            return AuthAttempt.reject();
        }

        DeviceToken token = new DeviceTokenDao().getByTokenHash(ApiKeyBasedSecurityFilter.sha256Hex(rawToken));
        if (token == null) {
            return AuthAttempt.reject();
        }
        User user = new UserDao().getById(token.getUserId());
        if (!isEligible(user) || !epochMatches(token.getCredentialEpoch(), user.getCredentialEpoch())) {
            return AuthAttempt.reject();
        }
        boolean externalOrigin = AuthenticationUtil.isExternalOrigin(user);
        if (DeviceTokenUtil.isExpired(token.getCreateDate(), token.getLastUsedDate(), token.getSignInDate(),
                externalOrigin, TOKEN_LIFETIME_MS, now)) {
            return AuthAttempt.reject();
        }

        DeviceTokenUtil.recordUse(token, externalOrigin, TOKEN_LIFETIME_MS, now);
        return AuthAttempt.authenticatedByDevice(user, token.getId());
    }
}
