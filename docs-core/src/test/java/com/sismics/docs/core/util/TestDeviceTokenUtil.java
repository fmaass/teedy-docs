package com.sismics.docs.core.util;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.Date;
import java.util.List;

/**
 * Unit tests of the device token format and of its two age limits.
 */
public class TestDeviceTokenUtil {
    private static final long DAY = 24L * 3600 * 1000;
    private static final long LIFETIME = 90 * DAY;
    private static final long NOW = 1_800_000_000_000L;

    private static Date ago(long millis) {
        return new Date(NOW - millis);
    }

    private static boolean expired(Date createDate, Date lastUsedDate, Date signInDate, boolean externalOrigin) {
        return DeviceTokenUtil.isExpired(createDate, lastUsedDate, signInDate, externalOrigin, LIFETIME, new Date(NOW));
    }

    @Test
    public void generatedTokensAreWellFormedAndDistinct() {
        String first = DeviceTokenUtil.generateToken();
        String second = DeviceTokenUtil.generateToken();

        Assertions.assertTrue(first.matches("tddev_[0-9a-f]{64}"), "unexpected token format");
        Assertions.assertTrue(DeviceTokenUtil.isWellFormed(first));
        Assertions.assertNotEquals(first, second);
    }

    @Test
    public void otherShapesAreNotWellFormed() {
        String hex = "0123456789abcdef".repeat(4);
        Assertions.assertTrue(DeviceTokenUtil.isWellFormed("tddev_" + hex), "control: the shape itself");
        for (String token : List.of("", "tddev_", "tddev_" + hex.substring(1), "tddev_" + hex + "0",
                "tddev_" + hex.toUpperCase(), "tddev_" + hex.substring(1) + "g", "tddev_" + hex + "\n",
                " tddev_" + hex, "tdapi_" + hex, hex)) {
            Assertions.assertFalse(DeviceTokenUtil.isWellFormed(token), () -> "accepted \"" + token + "\"");
        }
    }

    @Test
    public void anUnusedTokenExpiresExactlyOneLifetimeAfterItsCreation() {
        Assertions.assertFalse(expired(ago(LIFETIME - 1), null, ago(LIFETIME - 1), false));
        Assertions.assertTrue(expired(ago(LIFETIME), null, ago(LIFETIME), false), "exactly at the limit is expired");
        Assertions.assertTrue(expired(ago(LIFETIME + 1), null, ago(LIFETIME + 1), false));
    }

    @Test
    public void theIdleLimitCountsFromTheLastUse() {
        Date created = ago(3 * LIFETIME);
        Assertions.assertFalse(expired(created, ago(LIFETIME - 1), created, false));
        Assertions.assertTrue(expired(created, ago(LIFETIME), created, false), "exactly at the limit is expired");
        Assertions.assertTrue(expired(created, ago(LIFETIME + 1), created, false));
    }

    @Test
    public void anExternalAccountAlsoExpiresExactlyOneLifetimeAfterItsSignIn() {
        Date minuteAgo = ago(60_000);
        Assertions.assertFalse(expired(minuteAgo, minuteAgo, ago(LIFETIME - 1), true));
        Assertions.assertTrue(expired(minuteAgo, minuteAgo, ago(LIFETIME), true), "exactly at the limit is expired");
        Assertions.assertTrue(expired(minuteAgo, minuteAgo, ago(LIFETIME + 1), true));

        Assertions.assertFalse(expired(minuteAgo, minuteAgo, ago(LIFETIME + 1), false),
                "the sign-in date does not limit a local account");
    }

    @Test
    public void anExternalAccountAlsoHasTheIdleLimit() {
        Assertions.assertTrue(expired(ago(LIFETIME), null, ago(LIFETIME - DAY), true));
    }

    @Test
    public void theSameDatesExpireDifferentlyUnderAnotherLifetime() {
        Date created = ago(60 * DAY);
        Date now = new Date(NOW);
        for (boolean externalOrigin : new boolean[]{false, true}) {
            Assertions.assertFalse(
                    DeviceTokenUtil.isExpired(created, null, created, externalOrigin, 90 * DAY, now));
            Assertions.assertTrue(
                    DeviceTokenUtil.isExpired(created, null, created, externalOrigin, 30 * DAY, now));
        }
    }

    @Test
    public void theExpireDateIsTheEarlierOfTheTwoLimits() {
        Date created = ago(50 * DAY);
        Date used = ago(10 * DAY);
        Date signedIn = ago(60 * DAY);

        Assertions.assertEquals(new Date(NOW + 80 * DAY),
                DeviceTokenUtil.expireDate(created, used, signedIn, false, LIFETIME));
        Assertions.assertEquals(new Date(NOW + 30 * DAY),
                DeviceTokenUtil.expireDate(created, used, signedIn, true, LIFETIME));
        Assertions.assertEquals(new Date(NOW + 40 * DAY),
                DeviceTokenUtil.expireDate(created, null, signedIn, false, LIFETIME));
    }

    @Test
    public void aVeryLongLifetimeDoesNotOverflow() {
        long lifetime = Integer.MAX_VALUE * DAY;
        Assertions.assertFalse(DeviceTokenUtil.isExpired(ago(DAY), ago(DAY), ago(DAY), true, lifetime, new Date(NOW)));
    }
}
