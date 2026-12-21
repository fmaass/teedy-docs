package com.sismics.docs.core.util;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.TimeZone;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The last day of a share link is a date of the server's time zone, read at each use. Kiritimati (UTC+14) is
 * always one or two calendar days ahead of Pago Pago (UTC-11), so the same last day has passed in one and not
 * in the other; a zone kept from an earlier call gets one of the two wrong.
 *
 * <p>No database here: switching the zone of a running JVM is a test device, and the database driver keeps
 * the zone it first saw. A server never switches zones while it runs.</p>
 */
public class TestShareExpiryDay {
    private static final ZoneId AHEAD = ZoneId.of("Pacific/Kiritimati");
    private static final ZoneId BEHIND = ZoneId.of("Pacific/Pago_Pago");

    private TimeZone original;

    @BeforeEach
    public void keepZone() {
        original = TimeZone.getDefault();
    }

    @AfterEach
    public void restoreZone() {
        TimeZone.setDefault(original);
    }

    @Test
    public void todayFollowsTheZoneOfEachCall() {
        TimeZone.setDefault(TimeZone.getTimeZone(BEHIND));
        LocalDate behind = ShareExpiry.today();
        TimeZone.setDefault(TimeZone.getTimeZone(AHEAD));
        LocalDate ahead = ShareExpiry.today();
        Assertions.assertTrue(ahead.isAfter(behind), behind + " then " + ahead);
    }

    @Test
    public void lastDayHasPassedOnlyWhereTheServerIsAlreadyLater() {
        TimeZone.setDefault(TimeZone.getTimeZone(BEHIND));
        LocalDate lastDay = LocalDate.now(BEHIND);
        Assertions.assertFalse(ShareExpiry.isExpired(lastDay), "still the last day where the server is behind");

        TimeZone.setDefault(TimeZone.getTimeZone(AHEAD));
        Assertions.assertTrue(ShareExpiry.isExpired(lastDay), "past the last day where the server is ahead");
        Assertions.assertFalse(ShareExpiry.isExpired(LocalDate.now(AHEAD)), "the last day itself still works");
        Assertions.assertFalse(ShareExpiry.isExpired(null), "a link without a last day never expires");
    }

    @Test
    public void readsTheDateColumnTypesOfBothDrivers() {
        LocalDate day = LocalDate.of(2027, 1, 31);
        Assertions.assertEquals(day, ShareExpiry.fromColumn(day));
        Assertions.assertEquals(day, ShareExpiry.fromColumn(java.sql.Date.valueOf(day)));
        Assertions.assertNull(ShareExpiry.fromColumn(null));
        Assertions.assertThrows(IllegalArgumentException.class, () -> ShareExpiry.fromColumn("2027-01-31"));
    }
}
