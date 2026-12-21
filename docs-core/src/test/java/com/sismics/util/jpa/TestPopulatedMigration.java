package com.sismics.util.jpa;

import com.sismics.docs.core.util.ConfigUtil;
import com.sismics.docs.core.util.MetadataNumberBackfillUtil;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.Persistence;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.testcontainers.DockerClientFactory;
import org.testcontainers.containers.PostgreSQLContainer;

import java.io.InputStream;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import java.util.Locale;

/**
 * Data-loss guardrail for the destructive forward-only retirement migrations 037-039
 * (route/routemodel/routestep drop, vocabulary drop, LDAP_* config delete).
 *
 * <p>The existing {@link TestPostgresMigration} only proves a BLANK schema upgrades
 * cleanly. It cannot catch an over-delete, because there is no data to over-delete.
 * This test seeds a realistic POPULATED database at db.version=36 (the state immediately
 * before the retirements), including:
 * <ul>
 *   <li>rows in every table the destructive migrations touch (T_ROUTE / T_ROUTE_MODEL /
 *       T_ROUTE_STEP, T_VOCABULARY, and the LDAP_* rows in T_CONFIG);</li>
 *   <li>rows in RETAINED tables with FK relationships (T_USER, T_DOCUMENT, T_TAG,
 *       T_DOCUMENT_TAG, T_ACL, T_FILE) so an over-delete would be observable;</li>
 *   <li>both flavours of ACL that migration 037 targets (ACL_TYPE_C='ROUTING' and an ACL
 *       whose ACL_SOURCEID_C references a route-model id) plus retained USER-type ACLs.</li>
 * </ul>
 * It then runs the REAL upgrade path ({@link DbOpenHelper#open()} reading DB_VERSION=36)
 * and asserts that after the run: db.version=={@link #TARGET_VERSION}, the retired rows are gone (the workflow/
 * vocabulary tables are dropped by 037/038 and reinstated empty by 042, seeded with the
 * default review model + full vocabulary), and every retained row + FK relationship survives intact.
 *
 * <p>Runs on H2 locally (no Docker). {@link #populatedMigrationPreservesRetainedDataPostgres()}
 * runs the identical fixture on real PostgreSQL when Docker is available (CI).
 */
public class TestPopulatedMigration {

    /** Target version after the full upgrade path runs (retirements 037-039 + index 040 + LDAP-origin column 041 + workflow/vocabulary reinstatement 042 + metadata vocabulary-name column 043 + saved-filter table 044 + T_CONFIG.CFG_VALUE_C widening 045 + OIDC state provider-binding columns 046 + favorite table 047 + DOC_DESCRIPTION_C widening 048 + FIL_ROTATION_N column 049 + OIDC active-unique-username constraint 050 + T_CLEANUP_RUN protocol table 051 + CLEAN_STORAGE_LOCK sentinel 052 + T_INBOX_RECEIPT idempotency table + GLOBAL_QUOTA_LOCK sentinel 053 + T_USER locale column 054 + credential-epoch columns + forced-logout seed 055 + ghost-file covering index 056 + content-MAC column & index 057 + T_USER dark-mode column 058 + file processing-completion marker & reconciliation claim columns 059 + explicit document cover column 060 + pending-TOTP-key column & OIDC-account key clearing 061 + audit-feed order-matching indexes 062
     * + group-membership dedup & active-unique index 063 + raw .eml attachment toggle 064
     * + comment edit-date column 065 + T_ACCESS_EVENT access-event table 066
     * + saved-filter publication column 067 + tag-name whitespace repair 068
     * + tag icon column &amp; T_TAG_ICON 069 + T_TAG_SYNONYM tag-synonym table 070
     * + comparable number column on T_DOCUMENT_METADATA 071
     * + document-type tables &amp; T_DOCUMENT.DOC_IDTYPE_C 072
     * + session sign-in date column &amp; T_DEVICE_TOKEN &amp; T_DEVICE_CODE 073
     * + share-link last day column 074). */
    private static final int TARGET_VERSION = 74;

    /** Version the fixture is seeded at (before the retirements). */
    private static final int SEED_VERSION = 36;

    @Test
    public void populatedMigrationPreservesRetainedDataH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:populatedmigration;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runScenario(connection);
        }
    }

    @Test
    public void populatedMigrationPreservesRetainedDataPostgres() throws Exception {
        // Skip (not fail) when no Docker environment is available — the H2 test still runs.
        // On CI (Docker present) this exercises the identical fixture on real PostgreSQL,
        // catching the H2-passes/PostgreSQL-fails class of native-SQL bug.
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the populated-migration test");

        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runScenario(connection);
            }
        }
    }

    // --- 053 receipt unique index: CONCURRENT claim race on PostgreSQL (H2 is insufficient) --------

    /**
     * The import's exactly-once guarantee rests on the receipt's unique index serializing concurrent
     * claims of the SAME (identity digest, UIDVALIDITY, UID). H2's in-memory engine cannot faithfully
     * reproduce the two-connection race, so this is a PostgreSQL-specific test: two connections race to
     * insert the same triple with a barrier; exactly ONE commit succeeds and the other fails with a
     * constraint violation (SQLState class 23). This is the DB-level backstop the InboxService's
     * claim-first + fresh-transaction-confirm control flow (exercised on H2 in the docs-web
     * TestInboxSync) depends on.
     */
    @Test
    public void receiptUniqueIndexSerializesConcurrentClaimsPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL concurrent receipt-claim race test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            String url = postgres.getJdbcUrl();
            String user = postgres.getUsername();
            String pass = postgres.getPassword();

            // Build the full schema (including T_INBOX_RECEIPT from 053) on a setup connection.
            try (Connection setup = DriverManager.getConnection(url, user, pass)) {
                setup.setAutoCommit(false);
                buildSchemaToVersion(setup, TARGET_VERSION);
            }

            final java.util.concurrent.CyclicBarrier barrier = new java.util.concurrent.CyclicBarrier(2);
            final java.util.concurrent.atomic.AtomicInteger successes = new java.util.concurrent.atomic.AtomicInteger();
            final java.util.concurrent.atomic.AtomicInteger constraintFailures = new java.util.concurrent.atomic.AtomicInteger();

            Runnable claimer = () -> {
                try (Connection connection = DriverManager.getConnection(url, user, pass)) {
                    connection.setAutoCommit(false);
                    barrier.await();
                    try (java.sql.PreparedStatement ps = connection.prepareStatement(
                            "insert into T_INBOX_RECEIPT (INR_ID_C, INR_IDENTITY_C, INR_UIDVALIDITY_N, INR_UID_N, INR_CREATEDATE_D)"
                                    + " values (?, 'race-digest', 7, 500, NOW())")) {
                        ps.setString(1, java.util.UUID.randomUUID().toString());
                        ps.executeUpdate();
                        connection.commit();
                        successes.incrementAndGet();
                    } catch (SQLException e) {
                        connection.rollback();
                        String state = e.getSQLState();
                        if (state != null && state.startsWith("23")) {
                            constraintFailures.incrementAndGet();
                        } else {
                            throw e;
                        }
                    }
                } catch (Exception e) {
                    throw new RuntimeException(e);
                }
            };

            java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
            try {
                java.util.concurrent.Future<?> f1 = pool.submit(claimer);
                java.util.concurrent.Future<?> f2 = pool.submit(claimer);
                f1.get(30, java.util.concurrent.TimeUnit.SECONDS);
                f2.get(30, java.util.concurrent.TimeUnit.SECONDS);
            } finally {
                pool.shutdownNow();
            }

            Assertions.assertEquals(1, successes.get(),
                    "exactly one concurrent claim of the same receipt identity must commit");
            Assertions.assertEquals(1, constraintFailures.get(),
                    "the losing concurrent claim must fail with a unique-constraint violation");

            try (Connection verify = DriverManager.getConnection(url, user, pass)) {
                Assertions.assertEquals(1, count(verify, "T_INBOX_RECEIPT",
                                "INR_IDENTITY_C = 'race-digest' and INR_UIDVALIDITY_N = 7 and INR_UID_N = 500"),
                        "exactly one receipt row must exist for the raced identity");
            }
        }
    }

    // --- migration 050 duplicate-active-username PRECONDITION ABORT (both dialects) ---------------

    @Test
    public void migration050AbortsOnDuplicateActiveUsernameH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration050abort;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runDuplicateAbortScenario(connection);
        }
    }

    @Test
    public void migration050AbortsOnDuplicateActiveUsernamePostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-050 abort test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runDuplicateAbortScenario(connection);
            }
        }
    }

    /**
     * Migration 050 adds a unique active-username constraint. If the DB already holds duplicate
     * ACTIVE (case-insensitive) usernames — a should-never-happen anomaly the app precheck + OIDC
     * hash suffix prevent — 050 must ABORT the whole upgrade (a controlled precondition failure)
     * rather than silently rename rows. This seeds exactly that anomaly at v49 and asserts the 050
     * step fails, DB_VERSION stays at 49 (transaction rolled back), and the index is NOT created.
     */
    private static void runDuplicateAbortScenario(Connection connection) throws Exception {
        // Build the schema through v49 (the version immediately before 050).
        buildSchemaToVersion(connection, 49);
        Assertions.assertEquals(49, dbVersion(connection), "fixture must be at db.version 49 before 050");

        // Seed a DUPLICATE ACTIVE (case-insensitive) username: 'dupe' and 'DUPE', both active.
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('dup-1','user','dupe','x','d1@localhost',NOW(),'pk1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('dup-2','user','DUPE','x','d2@localhost',NOW(),'pk2')");
        }
        connection.commit();

        // Run ONLY the 050 step and assert it fails (the precondition abort fires).
        final boolean[] failed = {false};
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=49 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                // open() passes newVersion = configured db.version (50); run just the 050 script.
                executeAllScript(50);
            }
        };
        try {
            helper.open();
        } catch (IllegalStateException expected) {
            failed[0] = true;
        }
        Assertions.assertTrue(failed[0] || !helper.getExceptions().isEmpty(),
                "migration 050 must ABORT when duplicate active usernames exist (precondition failure)");

        // The failed upgrade transaction was rolled back: DB_VERSION stays at 49 and the index was
        // not created (both dupes still present, unchanged — no silent rename).
        Assertions.assertEquals(49, dbVersion(connection),
                "a failed 050 upgrade must leave DB_VERSION at 49 (transaction rolled back)");
        Assertions.assertFalse(indexExists(connection, "IDX_USER_USERNAME_ACTIVE", "T_USER"),
                "the unique index must NOT exist after an aborted 050 upgrade");
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'dup-1' and USE_USERNAME_C = 'dupe'"),
                "050 must NOT rename the duplicate rows (abort, not auto-rename)");
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'dup-2' and USE_USERNAME_C = 'DUPE'"),
                "050 must NOT rename the duplicate rows (abort, not auto-rename)");
    }

    // --- migration 050 Java preflight: NAMED collision diagnostic + fail-closed (both dialects) ----

    @Test
    public void migration050PreflightNamesCollisionsH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration050preflight;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runPreflightNamedDiagnosticScenario(connection);
        }
    }

    @Test
    public void migration050PreflightNamesCollisionsPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-050 preflight test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runPreflightNamedDiagnosticScenario(connection);
            }
        }
    }

    @Test
    public void migration050PreflightIgnoresSoftDeletedH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration050softdel;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runPreflightSoftDeletedNotFlaggedScenario(connection);
        }
    }

    @Test
    public void migration050PreflightIgnoresSoftDeletedPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-050 soft-delete test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runPreflightSoftDeletedNotFlaggedScenario(connection);
            }
        }
    }

    @Test
    public void migration050PreflightFiresBeforeAnyDdlFromBelow49H2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration050below49;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runPreflightFiresBeforeAnyDdlScenario(connection);
        }
    }

    @Test
    public void migration050PreflightFiresBeforeAnyDdlFromBelow49Postgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-050 below-49 preflight test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runPreflightFiresBeforeAnyDdlScenario(connection);
            }
        }
    }

    /**
     * Fix #1 proof: on a MULTI-version jump that crosses 50 from BELOW v49 (seed at v46), the
     * preflight must fire BEFORE any migration script runs — so the intervening scripts' DDL
     * (e.g. 047's T_FAVORITE) never executes and the "no database changes were applied" diagnostic
     * is TRUE. Seed a case-collision at v46, run the full upgrade to the configured target, and
     * assert: it throws {@link MigrationPreconditionException}; DB_VERSION stays 46; the 050 index
     * is absent; AND the 047 table T_FAVORITE was NOT created (proving no partial schema).
     */
    private static void runPreflightFiresBeforeAnyDdlScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 46);
        Assertions.assertEquals(46, dbVersion(connection), "fixture must be at db.version 46");
        // The 050 index does not exist yet at v46, so a case-collision can be seeded directly.
        Assertions.assertFalse(tableExists(connection, "T_FAVORITE"),
                "T_FAVORITE (created by 047) must not exist at v46");

        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('b49-1','user','Nina','x','n1@localhost',NOW(),'pk-n1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('b49-2','user','NINA','x','n2@localhost',NOW(),'pk-n2')");
        }
        connection.commit();

        MigrationPreconditionException thrown = null;
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=46 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                // If the preflight did NOT fire before this loop, 047's DDL would run and create
                // T_FAVORITE, leaving a partial schema after rollback on H2. The assertions below
                // prove that did not happen.
                for (int version = oldVersion + 1; version <= newVersion; version++) {
                    executeAllScript(version);
                }
            }
        };
        try {
            helper.open();
        } catch (IllegalStateException wrapped) {
            Throwable cause = wrapped.getCause();
            Assertions.assertInstanceOf(MigrationPreconditionException.class, cause,
                    "a below-49 upgrade that crosses 50 with a collision must fail with a MigrationPreconditionException cause");
            thrown = (MigrationPreconditionException) cause;
        }
        Assertions.assertNotNull(thrown, "the preflight must throw on a below-49 upgrade that crosses 50");
        Assertions.assertTrue(thrown.getMessage().contains("No database changes were applied"),
                "the diagnostic must state no changes were applied; was: " + thrown.getMessage());
        Assertions.assertTrue(thrown.getMessage().contains("Nina") && thrown.getMessage().contains("NINA"),
                "the diagnostic must name both colliding usernames; was: " + thrown.getMessage());

        // NO migration DDL ran: version unchanged, 050 index absent, AND the 047 table was never
        // created (the load-bearing proof the preflight fired before the loop, not inside 050).
        Assertions.assertEquals(46, dbVersion(connection),
                "a preflight abort from v46 must leave DB_VERSION at 46 (no migration ran)");
        Assertions.assertFalse(indexExists(connection, "IDX_USER_USERNAME_ACTIVE", "T_USER"),
                "the 050 index must NOT exist after a preflight-aborted below-49 upgrade");
        Assertions.assertFalse(tableExists(connection, "T_FAVORITE"),
                "047's T_FAVORITE must NOT exist — the preflight must fire BEFORE any migration DDL");
    }

    @Test
    public void migration050IdempotentAfterResolutionH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration050idem;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runPreflightIdempotencyScenario(connection);
        }
    }

    @Test
    public void migration050IdempotentAfterResolutionPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-050 idempotency test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runPreflightIdempotencyScenario(connection);
            }
        }
    }

    /**
     * Seed a 2-way (MaxMuster + maxmuster) AND a 3-way (Foo/FOO/foo) active collision at v49, then
     * run the 050 step. The Java preflight must throw a {@link MigrationPreconditionException} whose
     * message NAMES each colliding group's usernames AND user IDs, states no changes were applied,
     * and points at the remediation doc — and NO schema change may result (DB_VERSION stays 49, the
     * index is absent, and no row was renamed).
     */
    private static void runPreflightNamedDiagnosticScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 49);
        Assertions.assertEquals(49, dbVersion(connection), "fixture must be at db.version 49 before 050");

        try (Statement s = connection.createStatement()) {
            // 2-way collision.
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('mm-1','user','MaxMuster','x','mm1@localhost',NOW(),'pk-mm1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('mm-2','user','maxmuster','x','mm2@localhost',NOW(),'pk-mm2')");
            // 3-way collision.
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-1','user','Foo','x','foo1@localhost',NOW(),'pk-foo1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-2','user','FOO','x','foo2@localhost',NOW(),'pk-foo2')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-3','user','foo','x','foo3@localhost',NOW(),'pk-foo3')");
        }
        connection.commit();

        MigrationPreconditionException thrown = null;
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=49 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(50);
            }
        };
        try {
            helper.open();
        } catch (IllegalStateException wrapped) {
            // open() wraps the preflight exception as the cause of an IllegalStateException.
            Throwable cause = wrapped.getCause();
            Assertions.assertInstanceOf(MigrationPreconditionException.class, cause,
                    "the 050 preflight must fail closed with a MigrationPreconditionException cause");
            thrown = (MigrationPreconditionException) cause;
        }
        Assertions.assertNotNull(thrown, "the 050 preflight must throw MigrationPreconditionException on active collisions");

        String msg = thrown.getMessage();
        // Names every colliding username AND user id for both groups.
        for (String needle : new String[]{
                "MaxMuster", "maxmuster", "mm-1", "mm-2",
                "Foo", "FOO", "foo", "foo-1", "foo-2", "foo-3"}) {
            Assertions.assertTrue(msg.contains(needle),
                    "preflight message must name '" + needle + "'; was: " + msg);
        }
        Assertions.assertTrue(msg.contains("No database changes were applied"),
                "preflight message must state no changes were applied; was: " + msg);
        Assertions.assertTrue(msg.contains("README-username-collision"),
                "preflight message must point at the remediation doc; was: " + msg);

        // NO schema change: version unchanged, index absent, no rename.
        Assertions.assertEquals(49, dbVersion(connection),
                "a preflight-aborted 050 upgrade must leave DB_VERSION at 49");
        Assertions.assertFalse(indexExists(connection, "IDX_USER_USERNAME_ACTIVE", "T_USER"),
                "the unique index must NOT exist after a preflight-aborted 050 upgrade");
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'mm-1' and USE_USERNAME_C = 'MaxMuster'"),
                "050 preflight must NOT rename the colliding rows");
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'foo-2' and USE_USERNAME_C = 'FOO'"),
                "050 preflight must NOT rename the colliding rows");

        // Direct helper contract: two groups, with the expected members.
        connection.commit();
        List<UsernameCollisionPreflight.CollisionGroup> groups =
                UsernameCollisionPreflight.findActiveCollisions(connection);
        Assertions.assertEquals(2, groups.size(), "exactly two active collision groups expected");
        UsernameCollisionPreflight.CollisionGroup maxGroup = groups.stream()
                .filter(g -> g.foldedUsername.equals("maxmuster")).findFirst().orElseThrow();
        Assertions.assertEquals(2, maxGroup.usernames.size(), "the maxmuster group has 2 members");
        Assertions.assertTrue(maxGroup.userIds.containsAll(java.util.List.of("mm-1", "mm-2")),
                "the maxmuster group names both user ids");
        UsernameCollisionPreflight.CollisionGroup fooGroup = groups.stream()
                .filter(g -> g.foldedUsername.equals("foo")).findFirst().orElseThrow();
        Assertions.assertEquals(3, fooGroup.usernames.size(), "the foo group has 3 members");
    }

    /**
     * A case-variant where exactly ONE row is soft-deleted must NOT be flagged: the 050 constraint
     * is active-only. Seed active 'alice' + soft-deleted 'Alice' at v49; the preflight must find no
     * collision and the full 050 step must proceed (DB_VERSION advances, index created).
     */
    private static void runPreflightSoftDeletedNotFlaggedScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 49);
        Assertions.assertEquals(49, dbVersion(connection), "fixture must be at db.version 49 before 050");

        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('al-active','user','alice','x','al1@localhost',NOW(),'pk-al1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_DELETEDATE_D, USE_PRIVATEKEY_C) values ('al-deleted','user','Alice','x','al2@localhost',NOW(),NOW(),'pk-al2')");
        }
        connection.commit();

        // Helper contract: no active collision (the soft-deleted variant is excluded).
        Assertions.assertTrue(UsernameCollisionPreflight.findActiveCollisions(connection).isEmpty(),
                "a soft-deleted case variant must NOT be flagged as an active collision");

        // Run just the 050 step: it must proceed cleanly.
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=49 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(50);
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(),
                "050 must proceed when the only case variant is soft-deleted");
        Assertions.assertEquals(50, dbVersion(connection),
                "050 must advance DB_VERSION to 50 when no active collision exists");
        Assertions.assertTrue(indexExists(connection, "IDX_USER_USERNAME_ACTIVE", "T_USER"),
                "050 must create the active-username unique index when no active collision exists");
    }

    /**
     * Idempotency: (a) after collisions are resolved the same 050 path proceeds, and (b) a DB
     * already at db.version &gt;= 50 does NOT re-run 050 (so the preflight never re-fires on an
     * already-migrated DB even if a later re-introduced collision would trip it).
     */
    private static void runPreflightIdempotencyScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 49);

        // Seed a collision, resolve it (rename one), then confirm 050 proceeds.
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('idem-1','user','Sam','x','s1@localhost',NOW(),'pk-s1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('idem-2','user','sam','x','s2@localhost',NOW(),'pk-s2')");
        }
        connection.commit();
        Assertions.assertEquals(1, UsernameCollisionPreflight.findActiveCollisions(connection).size(),
                "seeded collision must be detected");

        // Resolve: rename one (the supported remediation outcome).
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_USER set USE_USERNAME_C = 'sam2' where USE_ID_C = 'idem-2'");
        }
        connection.commit();
        Assertions.assertTrue(UsernameCollisionPreflight.findActiveCollisions(connection).isEmpty(),
                "no collision must remain after the rename");

        // The same path now proceeds to 050.
        DbOpenHelper up = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                for (int version = oldVersion + 1; version <= 50; version++) {
                    executeAllScript(version);
                }
            }
        };
        up.open();
        Assertions.assertTrue(up.getExceptions().isEmpty(), "050 must proceed after resolution");
        Assertions.assertEquals(50, dbVersion(connection), "DB advanced to 50 after resolution");

        // (b) Already at >=50 with a case-collision PRESENT in the data: the preflight must be
        //     SKIPPED (oldVersion >= 50), so an upgrade to the target does NOT throw. To create a
        //     genuine active case-collision at v50 we must first drop the 050 unique index (which
        //     would otherwise reject the second active insert); the collision then exists in the
        //     rows exactly as a re-introduced anomaly would, yet the >=50 upgrade completes cleanly
        //     because the crossing-50 preflight never fires. This is the real proof of the skip.
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("drop index IDX_USER_USERNAME_ACTIVE");
        }
        connection.commit();
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('reintro-1','user','Kim','x','k1@localhost',NOW(),'pk-k1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('reintro-2','user','KIM','x','k2@localhost',NOW(),'pk-k2')");
        }
        connection.commit();
        Assertions.assertEquals(1, UsernameCollisionPreflight.findActiveCollisions(connection).size(),
                "a genuine active case-collision must be present at v50 for this to prove the skip");

        DbOpenHelper rerun = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                Assertions.assertTrue(oldVersion >= 50,
                        "an already-migrated DB must report oldVersion >= 50 so the crossing-50 preflight is skipped");
                for (int version = oldVersion + 1; version <= newVersion; version++) {
                    executeAllScript(version);
                }
            }
        };
        // The whole point: this must NOT throw even though a case-collision is present, because the
        // crossing-50 preflight is skipped for oldVersion >= 50.
        rerun.open();
        Assertions.assertTrue(rerun.getExceptions().isEmpty(),
                "an upgrade from >=50 must skip the preflight and complete cleanly despite a present collision");
        int target = Integer.parseInt(ConfigUtil.getConfigBundle().getString("db.version"));
        Assertions.assertEquals(target, dbVersion(connection),
                "the DB lands on the configured target version without re-running (or re-firing) the 050 preflight");
    }

    // --- remediation SCRIPTS: H2 leaves DB unchanged on bad input; N-way group resolvable ----------

    /**
     * FIX #1 proof (H2 script). Running the real H2 remediation Section-2 block through a
     * stop-on-error runner (H2 {@code RunScript}) with BAD input must leave T_USER UNCHANGED —
     * no rename persisted. Two bad inputs are proven, each on a fresh v49 fixture:
     * (a) a missing target USE_ID_C, and (b) a new name that case-insensitively collides with
     * another active user. In both cases the pre-check guard forces a NOT-NULL-PK violation that
     * halts the run BEFORE the rename and BEFORE COMMIT, so nothing is committed.
     *
     * <p>H2 only: the mechanism is the RunScript stop-on-error halt. On PostgreSQL the equivalent
     * guard {@code RAISE}s and aborts the transaction (covered structurally by the script design);
     * this behavioural test exercises the H2-specific abort mechanism that FIX #1 addresses.
     */
    @Test
    public void remediationH2BadInputLeavesDbUnchanged() throws Exception {
        // (a) missing target id.
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:remH2badTarget;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            seedThreeWayCollisionAtV49(connection);
            String block = h2Section2()
                    .replace("<TARGET_ID>", "no-such-id")
                    .replace("<NEW_NAME>", "foo_one")
                    .replace("<OLD_NAME>", "Foo");
            boolean halted = runH2Section2ExpectingHalt(connection, block);
            Assertions.assertTrue(halted,
                    "the H2 remediation must HALT on a missing target id (pre-check guard fires)");
            assertUsernameUnchanged(connection, "foo-1", "Foo");
            assertUsernameUnchanged(connection, "foo-2", "FOO");
            assertUsernameUnchanged(connection, "foo-3", "foo");
        }

        // (b) new name collides case-insensitively with another active user.
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:remH2badCollide;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            seedThreeWayCollisionAtV49(connection);
            String block = h2Section2()
                    .replace("<TARGET_ID>", "foo-1")
                    .replace("<NEW_NAME>", "FOO")   // collides (case-insensitively) with foo-2 'FOO'
                    .replace("<OLD_NAME>", "Foo");
            boolean halted = runH2Section2ExpectingHalt(connection, block);
            Assertions.assertTrue(halted,
                    "the H2 remediation must HALT when the new name collides with another active user");
            assertUsernameUnchanged(connection, "foo-1", "Foo");
            assertUsernameUnchanged(connection, "foo-2", "FOO");
            assertUsernameUnchanged(connection, "foo-3", "foo");
        }
    }

    /**
     * FIX #2 proof (H2 script). A genuine 3-way ACTIVE collision (Foo/FOO/foo) is fully resolved by
     * TWO successive single-member renames to distinct non-colliding names, with NO spurious abort
     * (the old-name "still collides" check was removed), and the global Section-3 check then reports
     * zero remaining collisions. Proven against the REAL H2 remediation Section-2 block via RunScript.
     */
    @Test
    public void remediationH2ThreeWayCollisionResolvesOneAtATime() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:remH2threeway;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            seedThreeWayCollisionAtV49(connection);
            String block = h2Section2();

            // Rename #1: foo-1 (Foo) -> foo_one. foo-2/foo-3 still collide; this must NOT abort.
            org.h2.tools.RunScript.execute(connection, new java.io.StringReader(
                    block.replace("<TARGET_ID>", "foo-1")
                         .replace("<NEW_NAME>", "foo_one")
                         .replace("<OLD_NAME>", "Foo")));
            assertUsernameUnchanged(connection, "foo-1", "foo_one");

            // Rename #2: foo-2 (FOO) -> foo_two. Now no group collides.
            org.h2.tools.RunScript.execute(connection, new java.io.StringReader(
                    block.replace("<TARGET_ID>", "foo-2")
                         .replace("<NEW_NAME>", "foo_two")
                         .replace("<OLD_NAME>", "FOO")));
            assertUsernameUnchanged(connection, "foo-2", "foo_two");
            assertUsernameUnchanged(connection, "foo-3", "foo");   // the kept member is untouched

            // Global Section-3 check: zero colliding active groups remain.
            Assertions.assertEquals(0, scalarCount(connection,
                    "select count(*) from (select lower(USE_USERNAME_C) un from T_USER "
                            + "where USE_DELETEDATE_D is null group by lower(USE_USERNAME_C) having count(*) > 1) g"),
                    "after two single-member renames the global collision check must report zero groups");
        }
    }

    /**
     * FIX #2 proof (PostgreSQL script), when Docker is available. The same 3-way collision is
     * resolved one member at a time by running the REAL PostgreSQL Section-2 block (with the psql
     * {@code :'var'} variables pre-substituted, since JDBC has no psql variable layer) — no spurious
     * abort — and the global check then reports zero collisions. Skipped (not failed) without Docker.
     */
    @Test
    public void remediationPostgresThreeWayCollisionResolvesOneAtATime() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the remediation-script test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(true);   // let each pg Section-2 block manage its own BEGIN/COMMIT
                seedThreeWayCollisionAtV49Postgres(connection);

                runPgSection2(connection, "foo-1", "foo_one", "Foo");
                assertUsernameUnchanged(connection, "foo-1", "foo_one");
                runPgSection2(connection, "foo-2", "foo_two", "FOO");
                assertUsernameUnchanged(connection, "foo-2", "foo_two");
                assertUsernameUnchanged(connection, "foo-3", "foo");

                Assertions.assertEquals(0, scalarCount(connection,
                        "select count(*) from (select lower(USE_USERNAME_C) un from T_USER "
                                + "where USE_DELETEDATE_D is null group by lower(USE_USERNAME_C) having count(*) > 1) g"),
                        "after two single-member renames the global collision check must report zero groups (PG)");

                // Bad input on PG: a colliding new name must RAISE and abort — nothing renamed.
                boolean aborted = false;
                try {
                    runPgSection2(connection, "foo-3", "foo_two", "foo");   // 'foo_two' now taken by foo-2
                } catch (SQLException e) {
                    aborted = true;
                    // The block's own BEGIN left the transaction aborted after the RAISE; clear it so
                    // the read-back below runs on a clean transaction (an operator would ROLLBACK too).
                    try (Statement s = connection.createStatement()) {
                        s.execute("ROLLBACK");
                    }
                }
                Assertions.assertTrue(aborted,
                        "the PostgreSQL remediation must abort when the new name collides with another active user");
                assertUsernameUnchanged(connection, "foo-3", "foo");
            }
        }
    }

    /** Extract the Section-2 block (SET AUTOCOMMIT OFF; .. COMMIT;) from the real H2 remediation script. */
    private static String h2Section2() throws Exception {
        return section2Block(readRemediationScript("username-collision-h2.sql"));
    }

    /**
     * Run the H2 Section-2 block via {@link org.h2.tools.RunScript} (stop-on-error) and report whether
     * it HALTED on an error. On a halt the connection is rolled back to the last committed state,
     * exactly as an operator discarding a failed run would leave it.
     */
    private static boolean runH2Section2ExpectingHalt(Connection connection, String block) throws Exception {
        try {
            org.h2.tools.RunScript.execute(connection, new java.io.StringReader(block));
            return false;
        } catch (SQLException expected) {
            connection.rollback();
            return true;
        }
    }

    /** Read a remediation script from the classpath (/db/remediation/&lt;name&gt;). */
    private static String readRemediationScript(String name) throws Exception {
        try (InputStream is = TestPopulatedMigration.class.getResourceAsStream("/db/remediation/" + name)) {
            Assertions.assertNotNull(is, "remediation script must be on the classpath: " + name);
            return new String(is.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
        }
    }

    /** Slice out the Section-2 block from "SET AUTOCOMMIT OFF;" through the first standalone "COMMIT;". */
    private static String section2Block(String script) {
        int start = script.indexOf("SET AUTOCOMMIT OFF;");
        Assertions.assertTrue(start >= 0, "H2 script must contain 'SET AUTOCOMMIT OFF;'");
        int commit = script.indexOf("\nCOMMIT;", start);
        Assertions.assertTrue(commit >= 0, "H2 script must contain a standalone 'COMMIT;' after Section 2");
        return script.substring(start, commit + "\nCOMMIT;".length());
    }

    /**
     * Run the PostgreSQL Section-2 rename block against a live connection. psql {@code :'var'}
     * variables have no JDBC equivalent, so pre-substitute them (single-quoted, matching the psql
     * {@code :'var'} form) before executing the block as one JDBC statement batch.
     */
    private static void runPgSection2(Connection connection, String targetId, String newName, String oldName)
            throws Exception {
        String block = section2BlockPg(readRemediationScript("username-collision-postgresql.sql"));
        String sql = block
                .replace(":'target_id'", "'" + targetId + "'")
                .replace(":'new_name'", "'" + newName + "'");
        try (Statement s = connection.createStatement()) {
            s.execute(sql);
        }
    }

    /** Slice the PostgreSQL Section-2 block from "BEGIN;" through the first standalone "COMMIT;". */
    private static String section2BlockPg(String script) {
        int start = script.indexOf("\nBEGIN;");
        Assertions.assertTrue(start >= 0, "PG script must contain a standalone 'BEGIN;'");
        int commit = script.indexOf("\nCOMMIT;", start);
        Assertions.assertTrue(commit >= 0, "PG script must contain a standalone 'COMMIT;' after Section 2");
        return script.substring(start + 1, commit + "\nCOMMIT;".length());
    }

    /** Seed the minimal v49 schema plus a 3-way active collision (Foo/FOO/foo) on an H2 connection. */
    private static void seedThreeWayCollisionAtV49(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 49);
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-1','user','Foo','x','foo1@localhost',NOW(),'pk-f1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-2','user','FOO','x','foo2@localhost',NOW(),'pk-f2')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-3','user','foo','x','foo3@localhost',NOW(),'pk-f3')");
        }
        connection.commit();
    }

    /**
     * PostgreSQL variant: the 050 unique index rejects a second active case-variant, so build to v49
     * (before 050), seed the collision, and stay pre-050. autoCommit is true here.
     */
    private static void seedThreeWayCollisionAtV49Postgres(Connection connection) throws Exception {
        boolean prevAuto = connection.getAutoCommit();
        connection.setAutoCommit(false);
        buildSchemaToVersion(connection, 49);
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-1','user','Foo','x','foo1@localhost',NOW(),'pk-f1')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-2','user','FOO','x','foo2@localhost',NOW(),'pk-f2')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('foo-3','user','foo','x','foo3@localhost',NOW(),'pk-f3')");
        }
        connection.commit();
        connection.setAutoCommit(prevAuto);
    }

    /** Assert an active user's committed username equals the expected value (case-sensitive). */
    private static void assertUsernameUnchanged(Connection connection, String userId, String expected) throws Exception {
        try (Statement s = connection.createStatement();
             ResultSet rs = s.executeQuery(
                     "select USE_USERNAME_C from T_USER where USE_ID_C = '" + userId + "'")) {
            Assertions.assertTrue(rs.next(), "user " + userId + " must exist");
            Assertions.assertEquals(expected, rs.getString(1),
                    "user " + userId + " username must be '" + expected + "'");
        }
    }

    /**
     * The full scenario, dialect-agnostic (DbOpenHelper derives the dialect from the
     * connection): build a v36 schema, seed it, prove the retired rows exist, run the
     * real upgrade, prove the retired rows are gone and the retained rows survived. The FIL_ROTATION_N
     * column added by 049 is proven to round-trip on the retained file row (5j).
     */
    private static void runScenario(Connection connection) throws Exception {
        // 1. Build the schema up to db.version=36 using the REAL migration scripts.
        buildSchemaToSeedVersion(connection);

        // 2. Seed representative rows into retired AND retained tables.
        seedPopulatedDatabase(connection);
        connection.commit();

        // 3. Assert the retired-table rows exist BEFORE the migration (proves the fixture
        //    actually populated them, so the post-migration "gone" assertions are meaningful).
        // Assert our specific seeded rows exist (migration 015 also seeds a default route
        // model, so a raw table count would be > 1 — pin to our ids).
        Assertions.assertEquals(1, count(connection, "T_ROUTE_MODEL", "RTM_ID_C = 'rtm-1'"), "seed: route model must exist pre-migration");
        Assertions.assertEquals(1, count(connection, "T_ROUTE", "RTE_ID_C = 'rte-1'"), "seed: route must exist pre-migration");
        Assertions.assertEquals(1, count(connection, "T_ROUTE_STEP", "RTP_ID_C = 'rtp-1'"), "seed: route step must exist pre-migration");
        Assertions.assertEquals(1, count(connection, "T_VOCABULARY", "VOC_ID_C = 'voc-1'"), "seed: vocabulary must exist pre-migration");
        Assertions.assertEquals(2, countLdapConfig(connection), "seed: LDAP_* config rows must exist pre-migration");
        Assertions.assertEquals(1, count(connection, "T_ACL", "ACL_TYPE_C = 'ROUTING'"),
                "seed: a ROUTING acl must exist pre-migration");
        Assertions.assertEquals(1, count(connection, "T_ACL", "ACL_SOURCEID_C = 'rtm-1'"),
                "seed: a route-model-scoped acl must exist pre-migration");

        // (#197) Model the real input of an upgrade: a database created before this feature has NO
        // INBOX_EML_ATTACH row. The fixture builds its schema with TODAY's base install script, which
        // seeds the row for fresh installations, so remove it here — otherwise this test would assert the
        // fresh-install branch while claiming to test the upgrade one.
        try (Statement statement = connection.createStatement()) {
            statement.executeUpdate("delete from T_CONFIG where CFG_ID_C = 'INBOX_EML_ATTACH'");
        }
        connection.commit();
        Assertions.assertNull(configValue(connection, "INBOX_EML_ATTACH"),
                "seed: the raw .eml toggle must be absent pre-migration");

        // Snapshot of retained data that must survive untouched.
        Assertions.assertEquals(SEED_VERSION, dbVersion(connection), "seed: DB_VERSION must be 36 before upgrade");

        // 4. Run the REAL upgrade path. open() reads DB_VERSION=36 and runs onUpgrade(36, 50).
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() throws Exception {
                // Must never be called: DB_VERSION=36 is present, so open() upgrades.
                throw new IllegalStateException("onCreate must not run when DB_VERSION is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                for (int version = oldVersion + 1; version <= newVersion; version++) {
                    executeAllScript(version);
                }
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(),
                "migrations 037-050 must run cleanly on a populated database");

        // 5a. Landed on target version.
        Assertions.assertEquals(TARGET_VERSION, dbVersion(connection),
                "DB_VERSION must be " + TARGET_VERSION + " after the full upgrade path");

        // 5a-bis. (#197) Migration 064 seeded the raw .eml attachment toggle OFF: an upgraded
        //         installation keeps importing exactly what it imported before, and starts charging
        //         nothing extra against its quota, until an operator turns the feature on.
        Assertions.assertEquals("false", configValue(connection, "INBOX_EML_ATTACH"),
                "064 must seed the raw .eml attachment toggle OFF on an upgrade");

        // 5a'. Migration 040 created the tag-leading covering index on T_DOCUMENT_TAG.
        Assertions.assertTrue(indexExists(connection, "IDX_DOT_TAG"),
                "040 must create the IDX_DOT_TAG index on T_DOCUMENT_TAG");

        // 5a''. Migration 044 created the per-user saved-filter table + its unique
        //       (user, name) index. Prove the table exists and is empty (a new table
        //       never carries seed rows). The FK-resolvability and unique-index
        //       enforcement are exercised at the very end (5f) so a PostgreSQL
        //       duplicate-key error — which poisons the current transaction — cannot
        //       corrupt the intervening retained-data assertions.
        Assertions.assertTrue(tableExists(connection, "T_SAVED_FILTER"),
                "044 must create the T_SAVED_FILTER table");
        Assertions.assertEquals(0, count(connection, "T_SAVED_FILTER", "1 = 1"),
                "044 must not seed any saved-filter rows");

        // 5a'''. Migration 067 added the PUBLICATION column (#51). Additive and nullable:
        //        NULL means "not published", which is what every pre-067 row is and must
        //        stay — an upgrade that published anything would expose one user's filters
        //        to the whole instance silently.
        Assertions.assertTrue(columnExists(connection, "T_SAVED_FILTER", "SFL_PUBLISHDATE_D"),
                "067 must add the SFL_PUBLISHDATE_D column to T_SAVED_FILTER");

        // 5a''''. Migration 069 added the tag ICON column and the custom icon set (#287). The
        //         column is additive and nullable, and the retained tag below proves the upgrade
        //         gave it NO icon — an upgrade that invented one would change how every existing
        //         tag is drawn, everywhere it is drawn. The new table arrives empty: an icon set
        //         has to be uploaded, never seeded.
        Assertions.assertTrue(columnExists(connection, "T_TAG", "TAG_ICON_C"),
                "069 must add the TAG_ICON_C column to T_TAG");
        Assertions.assertTrue(tableExists(connection, "T_TAG_ICON"),
                "069 must create the T_TAG_ICON table");
        Assertions.assertEquals(0, count(connection, "T_TAG_ICON", "1 = 1"),
                "069 must not seed any icon rows");
        Assertions.assertEquals(1, count(connection, "T_TAG", "TAG_ID_C = 'tag-1' and TAG_ICON_C is null"),
                "069 must leave an existing tag without an icon");

        // 5a'''''. Migration 070 added tag SYNONYMS (#280). The table arrives EMPTY: a synonym is
        //          a name somebody chose, so an upgrade that invented one would make a word
        //          resolve to a tag nobody pointed it at. The retained tag below proves the
        //          upgrade left it with none, which is also what keeps every existing
        //          `tag:<something>` search answering exactly what it answered before.
        Assertions.assertTrue(tableExists(connection, "T_TAG_SYNONYM"),
                "070 must create the T_TAG_SYNONYM table");
        Assertions.assertEquals(0, count(connection, "T_TAG_SYNONYM", "1 = 1"),
                "070 must not seed any synonym rows");
        Assertions.assertEquals(0, count(connection, "T_TAG_SYNONYM", "TSY_IDTAG_C = 'tag-1'"),
                "070 must leave an existing tag without synonyms");

        // 5a''''''. Migration 071 added the comparable NUMBER of a metadata value and the two indexes the
        //           metadata search reads by. runMetadataNumberScenario covers the populated table.
        Assertions.assertTrue(columnExists(connection, "T_DOCUMENT_METADATA", "DME_NUMBER_N"),
                "071 must add the DME_NUMBER_N column to T_DOCUMENT_METADATA");
        Assertions.assertTrue(indexExists(connection, "IDX_DME_IDMETADATA_NUMBER", "T_DOCUMENT_METADATA"),
                "071 must create the (definition, number) index");
        Assertions.assertTrue(indexExists(connection, "IDX_DME_IDDOCUMENT", "T_DOCUMENT_METADATA"),
                "071 must create the document index");

        // 5a. Migration 072 added DOCUMENT TYPES. Both tables arrive EMPTY and the retained
        //           document has NO type: which types exist is an administrator's decision, and an
        //           upgrade that assigned one would claim something about a document nobody said.
        //           The constraints are exercised at the end (5s).
        Assertions.assertEquals(0, count(connection, "T_DOCUMENT_TYPE"),
                "072 must create T_DOCUMENT_TYPE and seed no type");
        Assertions.assertEquals(0, count(connection, "T_DOCUMENT_TYPE_METADATA"),
                "072 must create T_DOCUMENT_TYPE_METADATA and seed no link");
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT", "DOC_ID_C = 'doc-1' and DOC_IDTYPE_C is null"),
                "072 must leave an existing document without a type");

        // 5a-073. Migration 073 added the sign-in date of a session and the two tables of the device
        //         sign-in. Both tables arrive empty, and an existing session keeps no date.
        assertDeviceTables(connection);
        Assertions.assertEquals(1, count(connection, "T_AUTHENTICATION_TOKEN",
                        "AUT_ID_C = 'session-1' and AUT_CREATIONDATE_D = timestamp '2026-01-02 03:04:05'"),
                "an existing session must keep its creation date");
        Assertions.assertEquals(1, count(connection, "T_AUTHENTICATION_TOKEN",
                        "AUT_ID_C = 'session-1' and AUT_SIGNINDATE_D is null"),
                "073 must not invent a sign-in date for an existing session");

        // 5b. The workflow/vocabulary tables were dropped by 037/038 (wiping the old rows) and then
        //     REINSTATED empty by 042. The data-loss guardrail is that the OLD seed rows did not
        //     survive the drop: the tables exist again but the retired rows are gone.
        Assertions.assertTrue(tableExists(connection, "T_ROUTE_STEP"), "T_ROUTE_STEP must be reinstated by 042");
        Assertions.assertTrue(tableExists(connection, "T_ROUTE"), "T_ROUTE must be reinstated by 042");
        Assertions.assertTrue(tableExists(connection, "T_ROUTE_MODEL"), "T_ROUTE_MODEL must be reinstated by 042");
        Assertions.assertTrue(tableExists(connection, "T_VOCABULARY"), "T_VOCABULARY must be reinstated by 042");
        Assertions.assertEquals(0, count(connection, "T_ROUTE_STEP", "RTP_ID_C = 'rtp-1'"), "old route step row must not survive the 037 drop");
        Assertions.assertEquals(0, count(connection, "T_ROUTE", "RTE_ID_C = 'rte-1'"), "old route row must not survive the 037 drop");
        Assertions.assertEquals(0, count(connection, "T_ROUTE_MODEL", "RTM_ID_C = 'rtm-1'"), "old route model row must not survive the 037 drop");
        Assertions.assertEquals(0, count(connection, "T_VOCABULARY", "VOC_ID_C = 'voc-1'"), "old vocabulary row must not survive the 038 drop");
        // 042 reinstatement seed landed: default review route model + full vocabulary.
        Assertions.assertEquals(1, count(connection, "T_ROUTE_MODEL", "RTM_ID_C = 'default-document-review'"), "042 must seed the default review route model");
        Assertions.assertEquals(270, count(connection, "T_VOCABULARY", "1 = 1"), "042 must seed 270 vocabulary rows");
        Assertions.assertEquals(3, count(connection, "T_ROUTE_MODEL_TARGET", "RMT_IDROUTEMODEL_C = 'default-document-review'"), "042 must seed 3 index rows for the default model");

        // 5c. Retired rows are gone: ROUTING and route-model-scoped ACLs deleted; LDAP_* config deleted.
        Assertions.assertEquals(0, count(connection, "T_ACL", "ACL_TYPE_C = 'ROUTING'"),
                "037 must delete ROUTING acls");
        Assertions.assertEquals(0, count(connection, "T_ACL", "ACL_SOURCEID_C = 'rtm-1'"),
                "037 must delete route-model-scoped acls");
        Assertions.assertEquals(0, countLdapConfig(connection), "039 must delete LDAP_* config rows");

        // 5d. RETAINED data survived intact — NO over-delete. This is the data-loss gate:
        //     if 037-039 over-reached, one of these counts drops and the test fails.
        Assertions.assertEquals(2, count(connection, "T_USER", "USE_ID_C in ('u-alice','u-bob')"),
                "retained users must survive");
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT", "DOC_ID_C = 'doc-1'"),
                "retained document must survive");
        Assertions.assertEquals(1, count(connection, "T_TAG", "TAG_ID_C = 'tag-1'"),
                "retained tag must survive");
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT_TAG", "DOT_ID_C = 'dt-1'"),
                "retained document-tag link must survive");
        Assertions.assertEquals(1, count(connection, "T_FILE", "FIL_ID_C = 'file-1'"),
                "retained file must survive");
        // Retained USER-type ACL must survive (037 only targets ROUTING / route-model-scoped acls).
        Assertions.assertEquals(1, count(connection, "T_ACL", "ACL_ID_C = 'acl-user-1'"),
                "retained USER acl must survive");
        // A retained non-LDAP config row must survive (039 only targets LDAP_* keys).
        Assertions.assertEquals(1, count(connection, "T_CONFIG", "CFG_ID_C = 'LUCENE_DIRECTORY_STORAGE'"),
                "retained config row must survive");

        // 5e. FK integrity of retained data: the surviving document still points at its user,
        //     its file, its tag link. A silent FK-cascade over-delete would break these joins.
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from T_DOCUMENT d join T_USER u on d.DOC_IDUSER_C = u.USE_ID_C where d.DOC_ID_C = 'doc-1'"),
                "retained document->user FK must remain resolvable");
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from T_FILE f join T_DOCUMENT d on f.FIL_IDDOC_C = d.DOC_ID_C where f.FIL_ID_C = 'file-1'"),
                "retained file->document FK must remain resolvable");
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from T_DOCUMENT_TAG dt join T_TAG t on dt.DOT_IDTAG_C = t.TAG_ID_C "
                                + "join T_DOCUMENT d on dt.DOT_IDDOCUMENT_C = d.DOC_ID_C where dt.DOT_ID_C = 'dt-1'"),
                "retained document-tag->tag/document FKs must remain resolvable");

        // 5f. Saved-filter table (044) end-to-end constraint check — LAST because a
        //     PostgreSQL duplicate-key error aborts the whole transaction. A row
        //     referencing a retained user inserts (FK to T_USER resolvable); a second
        //     row with the SAME (user, name) is rejected by IDX_SFL_USER_NAME. This is
        //     the concurrency backstop the DAO's flush-translation depends on, proven
        //     on BOTH dialects. Guard with a savepoint so the poisoned txn is recovered
        //     to a clean point on PostgreSQL before the final commit; H2 tolerates it too.
        connection.commit();
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_SAVED_FILTER (SFL_ID_C, SFL_IDUSER_C, SFL_NAME_C, SFL_QUERY_C, SFL_CREATEDATE_D) "
                    + "values ('sfl-1','u-alice','Invoices','tags=t1&search=acme',NOW())");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_SAVED_FILTER", "SFL_ID_C = 'sfl-1'"),
                "044 table must accept a saved filter referencing a retained user");
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from T_SAVED_FILTER f join T_USER u on f.SFL_IDUSER_C = u.USE_ID_C where f.SFL_ID_C = 'sfl-1'"),
                "saved-filter -> user FK must be resolvable");
        // 067 (#51): a row inserted WITHOUT naming the publication column is private. This is the
        // upgrade contract in data form — the column is not merely present, its absence of a value
        // is what keeps an existing filter unshared.
        Assertions.assertEquals(1, count(connection, "T_SAVED_FILTER", "SFL_ID_C = 'sfl-1' and SFL_PUBLISHDATE_D is null"),
                "067 must leave a saved filter unpublished unless a publication date is written");

        boolean duplicateRejected = false;
        java.sql.Savepoint sp = connection.setSavepoint("beforeDup");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_SAVED_FILTER (SFL_ID_C, SFL_IDUSER_C, SFL_NAME_C, SFL_QUERY_C, SFL_CREATEDATE_D) "
                    + "values ('sfl-dup','u-alice','Invoices','search=other',NOW())");
        } catch (java.sql.SQLException e) {
            duplicateRejected = true;
            connection.rollback(sp);
        }
        Assertions.assertTrue(duplicateRejected,
                "044 unique index IDX_SFL_USER_NAME must reject a duplicate (user, name) saved filter");

        // 5g. Migration 045 widened T_CONFIG.CFG_VALUE_C from varchar(250) to varchar(4000)
        //     so a footer-links JSON blob (or any long config value) fits. Prove a value
        //     LONGER than the old 250-char limit now inserts AND round-trips unchanged on
        //     BOTH dialects. Pre-045 this insert would have failed the length constraint.
        connection.commit();
        String longValue = "x".repeat(300);
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "insert into T_CONFIG (CFG_ID_C, CFG_VALUE_C) values ('LONG_CONFIG_PROBE', ?)")) {
            ps.setString(1, longValue);
            ps.executeUpdate();
        }
        connection.commit();
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "select CFG_VALUE_C from T_CONFIG where CFG_ID_C = 'LONG_CONFIG_PROBE'");
             ResultSet rs = ps.executeQuery()) {
            Assertions.assertTrue(rs.next(), "045 widened column: the long-value probe row must exist");
            Assertions.assertEquals(longValue, rs.getString(1),
                    "045 must widen CFG_VALUE_C so a >250-char value round-trips unchanged");
        }

        // 5h. Migration 047 created the per-user favorite table + its unique (user, document)
        //     index, both FKs resolvable. A favorite referencing a retained user + document
        //     inserts; a second favorite with the SAME (user, document) is rejected by
        //     IDX_FAV_USER_DOCUMENT (the concurrency backstop the DAO's idempotent create
        //     depends on), proven on BOTH dialects. Guarded with a savepoint so PostgreSQL's
        //     duplicate-key error is recovered before the final commit.
        connection.commit();
        Assertions.assertTrue(tableExists(connection, "T_FAVORITE"),
                "047 must create the T_FAVORITE table");
        Assertions.assertEquals(0, count(connection, "T_FAVORITE", "1 = 1"),
                "047 must not seed any favorite rows");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_FAVORITE (FAV_ID_C, FAV_IDUSER_C, FAV_IDDOCUMENT_C, FAV_CREATEDATE_D) "
                    + "values ('fav-1','u-alice','doc-1',NOW())");
        }
        connection.commit();
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from T_FAVORITE f join T_USER u on f.FAV_IDUSER_C = u.USE_ID_C "
                                + "join T_DOCUMENT d on f.FAV_IDDOCUMENT_C = d.DOC_ID_C where f.FAV_ID_C = 'fav-1'"),
                "favorite -> user AND document FKs must be resolvable");

        boolean favoriteDuplicateRejected = false;
        java.sql.Savepoint favSp = connection.setSavepoint("beforeFavDup");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_FAVORITE (FAV_ID_C, FAV_IDUSER_C, FAV_IDDOCUMENT_C, FAV_CREATEDATE_D) "
                    + "values ('fav-dup','u-alice','doc-1',NOW())");
        } catch (java.sql.SQLException e) {
            favoriteDuplicateRejected = true;
            connection.rollback(favSp);
        }
        Assertions.assertTrue(favoriteDuplicateRejected,
                "047 unique index IDX_FAV_USER_DOCUMENT must reject a duplicate (user, document) favorite");

        // NOTE ON CASE: the index column comparison is dialect-dependent. The base schema
        // runs `SET IGNORECASE TRUE` on H2 (dbupdate-000-0.sql), so on H2 the index is
        // effectively case-INSENSITIVE; PostgreSQL is case-SENSITIVE (the exact-case
        // contract). Rather than assert dialect-divergent behaviour here, the case
        // contract is verified at the resource layer (TestSavedFilterResource), whose
        // case-insensitive precheck gives users identical behaviour on both dialects. A
        // true-race differently-cased duplicate is only possible on PostgreSQL and is
        // documented as acceptable.

        // 5i. Migration 048 widened T_DOCUMENT.DOC_DESCRIPTION_C from varchar(4000) to
        //     varchar(50000) so a rich sanitized-HTML description fits. Prove a value
        //     LONGER than the old 4000-char limit now stores AND round-trips unchanged on
        //     BOTH dialects. Pre-048 this update would have overflowed the column.
        connection.commit();
        String longDescription = "d".repeat(5000);
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "update T_DOCUMENT set DOC_DESCRIPTION_C = ? where DOC_ID_C = 'doc-1'")) {
            ps.setString(1, longDescription);
            Assertions.assertEquals(1, ps.executeUpdate(),
                    "048 widened column: the long-description update must affect the retained document");
        }
        connection.commit();
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "select DOC_DESCRIPTION_C from T_DOCUMENT where DOC_ID_C = 'doc-1'");
             ResultSet rs = ps.executeQuery()) {
            Assertions.assertTrue(rs.next(), "048 widened column: the retained document row must exist");
            Assertions.assertEquals(longDescription, rs.getString(1),
                    "048 must widen DOC_DESCRIPTION_C so a >4000-char description round-trips unchanged");
        }

        // 5j. Migration 049 added T_FILE.FIL_ROTATION_N (int, default 0). Prove the retained file row
        //     defaulted to 0 (no crash on the ADD COLUMN over populated data) AND that a rotation
        //     value round-trips unchanged on BOTH dialects. Pre-049 the column does not exist, so this
        //     update would fail on an unknown column.
        connection.commit();
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "select FIL_ROTATION_N from T_FILE where FIL_ID_C = 'file-1'");
             ResultSet rs = ps.executeQuery()) {
            Assertions.assertTrue(rs.next(), "049 added column: the retained file row must exist");
            Assertions.assertEquals(0, rs.getInt(1),
                    "049 ADD COLUMN must default the existing file row's rotation to 0");
        }
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "update T_FILE set FIL_ROTATION_N = ? where FIL_ID_C = 'file-1'")) {
            ps.setInt(1, 270);
            Assertions.assertEquals(1, ps.executeUpdate(),
                    "049 column: the rotation update must affect the retained file row");
        }
        connection.commit();
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "select FIL_ROTATION_N from T_FILE where FIL_ID_C = 'file-1'");
             ResultSet rs = ps.executeQuery()) {
            Assertions.assertTrue(rs.next(), "049 column: the retained file row must exist");
            Assertions.assertEquals(270, rs.getInt(1),
                    "049 must add FIL_ROTATION_N so a rotation value round-trips unchanged");
        }

        // 5k. Migration 050 added the ACTIVE, CASE-INSENSITIVE unique username constraint
        //     (IDX_USER_USERNAME_ACTIVE), expressed as a PG partial index or an H2 generated
        //     column + plain unique index. The retained active user 'alice' (u-alice) already
        //     holds that name. Prove on BOTH dialects that: (a) a second ACTIVE user with a
        //     case-variant name 'ALICE' is REJECTED; (b) a SOFT-DELETED user may reuse 'alice'
        //     (NULLs/partial-predicate exclude soft-deleted rows). The DAO/resource layer relies
        //     on this as the race backstop for verbatim OIDC provisioning. Savepoint-guarded so a
        //     PostgreSQL duplicate-key error is recovered before the final commit.
        connection.commit();
        Assertions.assertTrue(indexExists(connection, "IDX_USER_USERNAME_ACTIVE", "T_USER"),
                "050 must create the IDX_USER_USERNAME_ACTIVE unique index on T_USER");

        boolean activeDuplicateRejected = false;
        java.sql.Savepoint dupSp = connection.setSavepoint("beforeUsernameDup");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) "
                    + "values ('u-alice2','user','ALICE','x','alice2@localhost',NOW(),'pk-a2')");
        } catch (java.sql.SQLException e) {
            activeDuplicateRejected = true;
            connection.rollback(dupSp);
        }
        Assertions.assertTrue(activeDuplicateRejected,
                "050 constraint must reject a second ACTIVE user with a case-insensitive-duplicate username");

        // A SOFT-DELETED user reusing the same name must be ACCEPTED (the constraint is active-only).
        connection.commit();
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_DELETEDATE_D, USE_PRIVATEKEY_C) "
                    + "values ('u-alice-del','user','alice','x','alicedel@localhost',NOW(),NOW(),'pk-ad')");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'u-alice-del'"),
                "050 constraint must allow a SOFT-DELETED user to reuse an active username (NULLs don't collide)");

        // 5l. Migration 053 created the IMAP import-receipt table (T_INBOX_RECEIPT) with a physical
        //     UNIQUE(identity digest, UIDVALIDITY, UID) index, and seeded the GLOBAL_QUOTA_LOCK sentinel
        //     alongside 052's CLEAN_STORAGE_LOCK. Prove on BOTH dialects: (a) the table exists and is
        //     empty; (b) a receipt referencing a retained document inserts and its FK is resolvable;
        //     (c) a second receipt with the SAME (digest, UIDVALIDITY, UID) is REJECTED by the unique
        //     index (the exactly-once backstop) while a different UID is accepted; (d) both sentinel
        //     rows exist. Savepoint-guarded so PostgreSQL's duplicate-key error is recovered before the
        //     final commit.
        connection.commit();
        Assertions.assertTrue(tableExists(connection, "T_INBOX_RECEIPT"),
                "053 must create the T_INBOX_RECEIPT table");
        Assertions.assertEquals(0, count(connection, "T_INBOX_RECEIPT", "1 = 1"),
                "053 must not seed any receipt rows");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_INBOX_RECEIPT (INR_ID_C, INR_IDENTITY_C, INR_UIDVALIDITY_N, INR_UID_N, INR_ACCOUNT_C, INR_FOLDER_C, INR_IDDOCUMENT_C, INR_CREATEDATE_D) "
                    + "values ('inr-1','abc123',42,1001,'imap.example.com:993:imap:u@x','INBOX','doc-1',NOW())");
        }
        connection.commit();
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from T_INBOX_RECEIPT r join T_DOCUMENT d on r.INR_IDDOCUMENT_C = d.DOC_ID_C where r.INR_ID_C = 'inr-1'"),
                "receipt -> document FK must be resolvable");

        boolean receiptDuplicateRejected = false;
        java.sql.Savepoint inrSp = connection.setSavepoint("beforeReceiptDup");
        try (Statement s = connection.createStatement()) {
            // Same (identity, UIDVALIDITY, UID), different id and null document — must be rejected.
            s.executeUpdate("insert into T_INBOX_RECEIPT (INR_ID_C, INR_IDENTITY_C, INR_UIDVALIDITY_N, INR_UID_N, INR_CREATEDATE_D) "
                    + "values ('inr-dup','abc123',42,1001,NOW())");
        } catch (java.sql.SQLException e) {
            receiptDuplicateRejected = true;
            connection.rollback(inrSp);
        }
        Assertions.assertTrue(receiptDuplicateRejected,
                "053 unique index IDX_INR_IDENTITY must reject a duplicate (digest, UIDVALIDITY, UID) receipt");

        // A different UID under the same digest/UIDVALIDITY is a different message — must be accepted.
        connection.commit();
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_INBOX_RECEIPT (INR_ID_C, INR_IDENTITY_C, INR_UIDVALIDITY_N, INR_UID_N, INR_CREATEDATE_D) "
                    + "values ('inr-2','abc123',42,1002,NOW())");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_INBOX_RECEIPT", "INR_ID_C = 'inr-2'"),
                "a distinct UID must be accepted (only the exact triple collides)");

        // (d) both mutual-exclusion sentinel rows exist.
        Assertions.assertEquals(1, count(connection, "T_CONFIG", "CFG_ID_C = 'CLEAN_STORAGE_LOCK'"),
                "052 CLEAN_STORAGE_LOCK sentinel must exist after the full upgrade");
        Assertions.assertEquals(1, count(connection, "T_CONFIG", "CFG_ID_C = 'GLOBAL_QUOTA_LOCK'"),
                "053 GLOBAL_QUOTA_LOCK sentinel must exist after the full upgrade");

        // 5m. DOC_IDFILECOVER_C (060) has DELIBERATELY NO foreign key, so a stale cover can never block a
        //     file/document purge — hence an arbitrary, non-existent file id must be accepted.
        connection.commit();
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from information_schema.columns where upper(table_name) = upper('T_DOCUMENT') and upper(column_name) = upper('DOC_IDFILECOVER_C')"),
                "060 must add the DOC_IDFILECOVER_C column to T_DOCUMENT");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_DOCUMENT set DOC_IDFILECOVER_C = 'file-1' where DOC_ID_C = 'doc-1'");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT", "DOC_ID_C = 'doc-1' and DOC_IDFILECOVER_C = 'file-1'"),
                "060 column: an explicit cover file id must round-trip");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_DOCUMENT set DOC_IDFILECOVER_C = 'no-such-file-0000' where DOC_ID_C = 'doc-1'");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT", "DOC_ID_C = 'doc-1' and DOC_IDFILECOVER_C = 'no-such-file-0000'"),
                "060 column must have NO foreign key: a dangling file id is accepted, so a stale cover can never block a purge");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_DOCUMENT set DOC_IDFILECOVER_C = null where DOC_ID_C = 'doc-1'");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT", "DOC_ID_C = 'doc-1' and DOC_IDFILECOVER_C is null"),
                "060 column must be nullable");

        // 5n. Migration 061 added the nullable pending-TOTP-key column (USE_TOTPKEYPENDING_C). Prove on
        //     BOTH dialects that the column exists and round-trips a value and back to null on the retained
        //     internal user (whose active key is untouched by 061's OIDC-only clear — u-alice has neither an
        //     active key nor an OIDC subject). The key-CLEARING behaviour of 061 (OIDC cleared vs LDAP /
        //     internal preserved) is proven separately in runTotpKeyClearingScenario.
        connection.commit();
        Assertions.assertEquals(1, scalarCount(connection,
                        "select count(*) from information_schema.columns where upper(table_name) = upper('T_USER') and upper(column_name) = upper('USE_TOTPKEYPENDING_C')"),
                "061 must add the USE_TOTPKEYPENDING_C column to T_USER");
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'u-alice' and USE_TOTPKEYPENDING_C is null"),
                "061 ADD COLUMN must default the existing user row's pending key to null");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_USER set USE_TOTPKEYPENDING_C = 'PENDINGSECRET123' where USE_ID_C = 'u-alice'");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'u-alice' and USE_TOTPKEYPENDING_C = 'PENDINGSECRET123'"),
                "061 column: a pending secret must round-trip");
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_USER set USE_TOTPKEYPENDING_C = null where USE_ID_C = 'u-alice'");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'u-alice' and USE_TOTPKEYPENDING_C is null"),
                "061 column must be nullable");

        // 5s. Migration 072's constraints, on populated data. The type in use is refused by the
        //     DATABASE, which is what backs the application's refusal when an assignment commits
        //     between its count and its delete.
        assertDocumentTypeConstraints(connection);

        // 5t. Running the migrations again changes nothing: an ordinary restart finds the version
        //     current, and a retry that replays the 072 script over its own finished schema (H2
        //     auto-commits DDL, so a failed upgrade can leave it behind) keeps every row.
        migrateAgain(connection, TARGET_VERSION);
        assertDocumentTypeRowsUntouched(connection);
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_CONFIG set CFG_VALUE_C = '" + (DOCUMENT_TYPE_VERSION - 1) + "' where CFG_ID_C = 'DB_VERSION'");
        }
        connection.commit();
        migrateAgain(connection, DOCUMENT_TYPE_VERSION - 1);
        assertDocumentTypeRowsUntouched(connection);

        connection.commit();
    }

    /** The migration that creates the document types. Fixed, so that later migrations do not move the retry past it. */
    private static final int DOCUMENT_TYPE_VERSION = 72;

    /** Seeds a type in use by the retained document, and proves what its constraints refuse. */
    private static void assertDocumentTypeConstraints(Connection connection) throws Exception {
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_METADATA (MET_ID_C, MET_NAME_C, MET_TYPE_C) values ('met-072','Amount','FLOAT')");
            s.executeUpdate("insert into T_DOCUMENT_TYPE (DTY_ID_C, DTY_NAME_C, DTY_ORDER_N) values ('dty-1','Invoice',0)");
            s.executeUpdate("insert into T_DOCUMENT_TYPE_METADATA (DTM_ID_C, DTM_IDTYPE_C, DTM_IDMETADATA_C, DTM_ORDER_N) values ('dtm-1','dty-1','met-072',0)");
        }
        connection.commit();

        // Each foreign key of the link table on its own: no document uses the type yet, so nothing
        // else can refuse in its place. All are reported, not only the first.
        String link = "insert into T_DOCUMENT_TYPE_METADATA (DTM_ID_C, DTM_IDTYPE_C, DTM_IDMETADATA_C, DTM_ORDER_N) values ";
        Assertions.assertAll(
                () -> assertConstraintRefuses(connection, link + "('dtm-2','dty-none','met-072',1)",
                        "a link to no type"),
                () -> assertConstraintRefuses(connection, "delete from T_DOCUMENT_TYPE where DTY_ID_C = 'dty-1'",
                        "deleting a type that still has links"),
                () -> assertConstraintRefuses(connection, link + "('dtm-2','dty-1','met-none',1)",
                        "a link to no definition"),
                () -> assertConstraintRefuses(connection, "delete from T_METADATA where MET_ID_C = 'met-072'",
                        "deleting a definition that a type lists"),
                () -> assertConstraintRefuses(connection, link + "('dtm-2','dty-1','met-072',1)",
                        "the same definition twice on one type"),
                () -> assertConstraintRefuses(connection,
                        "update T_DOCUMENT set DOC_IDTYPE_C = 'dty-none' where DOC_ID_C = 'doc-1'",
                        "a document pointing at no type"));

        // With the links out of the way, only the document holds the type.
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_DOCUMENT set DOC_IDTYPE_C = 'dty-1' where DOC_ID_C = 'doc-1'");
        }
        connection.commit();
        java.sql.Savepoint linksPresent = connection.setSavepoint();
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("delete from T_DOCUMENT_TYPE_METADATA where DTM_IDTYPE_C = 'dty-1'");
        }
        assertConstraintRefuses(connection, "delete from T_DOCUMENT_TYPE where DTY_ID_C = 'dty-1'",
                "deleting a type that a document uses");
        connection.rollback(linksPresent);
        connection.commit();
    }

    /** Runs one statement and requires an integrity-constraint refusal, leaving the transaction usable. */
    private static void assertConstraintRefuses(Connection connection, String sql, String what) throws Exception {
        java.sql.Savepoint before = connection.setSavepoint();
        String state = null;
        try (Statement s = connection.createStatement()) {
            s.executeUpdate(sql);
        } catch (SQLException e) {
            state = e.getSQLState();
        }
        connection.rollback(before);
        Assertions.assertTrue(state != null && state.startsWith("23"),
                "the database must refuse " + what + "; SQLState was " + state);
    }

    private static void assertDocumentTypeRowsUntouched(Connection connection) throws Exception {
        Assertions.assertEquals(TARGET_VERSION, dbVersion(connection), "DB_VERSION must be back at the target");
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT_TYPE"), "the type must survive a second run");
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT_TYPE_METADATA", "DTM_ID_C = 'dtm-1' and DTM_REQUIRED_B = false"),
                "the link must survive a second run, not required by default");
        Assertions.assertEquals(1, count(connection, "T_DOCUMENT", "DOC_ID_C = 'doc-1' and DOC_IDTYPE_C = 'dty-1'"),
                "the document must keep its type across a second run");
        Assertions.assertEquals(270, count(connection, "T_VOCABULARY"), "a second run must not seed twice");
    }

    /** Opens the database again through the real runner, as a restart does. */
    private static void migrateAgain(Connection connection, int expectedOldVersion) throws Exception {
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run when DB_VERSION is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                Assertions.assertEquals(expectedOldVersion, oldVersion);
                for (int version = oldVersion + 1; version <= newVersion; version++) {
                    executeAllScript(version);
                }
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(), "a second run must be clean");
    }

    // --- migration 061 TOTP-key clearing: OIDC cleared, LDAP + internal preserved (both dialects) -------

    @Test
    public void migration061ClearsOidcKeysPreservesOthersH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration061totp;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runTotpKeyClearingScenario(connection);
        }
    }

    @Test
    public void migration061ClearsOidcKeysPreservesOthersPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-061 TOTP-clearing test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runTotpKeyClearingScenario(connection);
            }
        }
    }

    /**
     * Build the schema to v60 (all origin columns present, but before 061), seed three ACTIVE users each
     * holding an active TOTP key — an OIDC-subject account, an LDAP account, and a plain internal account —
     * then run ONLY the 061 step. Assert: the OIDC account's key is CLEARED (dead state: it can never pass
     * native login), while the LDAP and internal accounts' keys are PRESERVED (both DO use native login),
     * and the new pending column is present and null for all three.
     */
    private static void runTotpKeyClearingScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 60);
        Assertions.assertEquals(60, dbVersion(connection), "fixture must be at db.version 60 before 061");

        try (Statement s = connection.createStatement()) {
            // OIDC-subject account (issuer+subject both set to satisfy the 055 all-or-none constraint).
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C, USE_TOTPKEY_C, USE_OIDC_ISSUER_C, USE_OIDC_SUBJECT_C) "
                    + "values ('totp-oidc','user','totp_oidc','x','oidc@localhost',NOW(),'pk-o','OIDCACTIVEKEY111','https://idp.example.com','sub-oidc')");
            // LDAP account (USE_LDAP_B true, no OIDC subject).
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C, USE_TOTPKEY_C, USE_LDAP_B) "
                    + "values ('totp-ldap','user','totp_ldap','x','ldap@localhost',NOW(),'pk-l','LDAPACTIVEKEY222',true)");
            // Plain internal account.
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C, USE_TOTPKEY_C) "
                    + "values ('totp-int','user','totp_int','x','int@localhost',NOW(),'pk-i','INTERNALACTIVEKEY333')");
        }
        connection.commit();

        // Run ONLY the 061 step (open() passes newVersion = configured db.version; run just 061).
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=60 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(61);
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(), "061 must run cleanly on a populated database");
        Assertions.assertEquals(61, dbVersion(connection), "061 must advance DB_VERSION to 61");

        // OIDC-subject account: active key CLEARED (dead state removed).
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'totp-oidc' and USE_TOTPKEY_C is null"),
                "061 must clear the active TOTP key on an OIDC-subject account");
        // LDAP account: active key PRESERVED (LDAP accounts pass native login and are challenged for TOTP).
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'totp-ldap' and USE_TOTPKEY_C = 'LDAPACTIVEKEY222'"),
                "061 must PRESERVE the active TOTP key on an LDAP account");
        // Internal account: active key PRESERVED.
        Assertions.assertEquals(1, count(connection, "T_USER", "USE_ID_C = 'totp-int' and USE_TOTPKEY_C = 'INTERNALACTIVEKEY333'"),
                "061 must PRESERVE the active TOTP key on an internal account");
        // The new pending column exists and is null for every seeded user.
        Assertions.assertEquals(3, count(connection, "T_USER",
                        "USE_ID_C in ('totp-oidc','totp-ldap','totp-int') and USE_TOTPKEYPENDING_C is null"),
                "061 pending column must be present and null for all seeded users");
    }

    // --- migration 062 audit-feed order-matching indexes (both dialects) -------------------------

    @Test
    public void migration062CreatesAuditFeedIndexesH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration062auditidx;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runAuditIndexScenario(connection);
        }
    }

    @Test
    public void migration062CreatesAuditFeedIndexesPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-062 audit-index test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runAuditIndexScenario(connection);
            }
        }
    }

    @Test
    public void migration062IsRetrySafeAfterPartialApplicationH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration062retry;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runAuditIndexRetryScenario(connection);
        }
    }

    @Test
    public void migration062IsRetrySafeAfterPartialApplicationPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-062 retry-safety test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runAuditIndexRetryScenario(connection);
            }
        }
    }

    /**
     * Build the schema to v61 (immediately before 062), seed a populated audit table — including a
     * LEGACY row whose LOG_CREATEDATE_D is NULL, which the base schema permits
     * (dbupdate-000-0.sql:15) and which index creation over a DESC key must tolerate — then run ONLY
     * the 062 step. Assert: no exception, DB_VERSION advances to 62, BOTH indexes are present in the
     * catalog, every seeded row survives, and the keyset order the indexes exist to serve still
     * returns the same sequence (checked over non-NULL dates only, since NULLS FIRST/LAST placement
     * under DESC is a dialect default, not part of this migration's contract).
     */
    private static void runAuditIndexScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 61);
        Assertions.assertEquals(61, dbVersion(connection), "fixture must be at db.version 61 before 062");
        Assertions.assertFalse(indexExists(connection, "IDX_LOG_CREATEDATE_ID", "T_AUDIT_LOG"),
                "the global-feed index must not exist before 062");
        Assertions.assertFalse(indexExists(connection, "IDX_LOG_USER_CREATEDATE_ID", "T_AUDIT_LOG"),
                "the per-user feed index must not exist before 062");

        seedAuditRows(connection);

        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=61 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(62);
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(),
                "062 must run cleanly on a populated audit table (including a NULL-createdate legacy row)");
        Assertions.assertEquals(62, dbVersion(connection), "062 must advance DB_VERSION to 62");

        Assertions.assertTrue(indexExists(connection, "IDX_LOG_CREATEDATE_ID", "T_AUDIT_LOG"),
                "062 must create IDX_LOG_CREATEDATE_ID on T_AUDIT_LOG");
        Assertions.assertTrue(indexExists(connection, "IDX_LOG_USER_CREATEDATE_ID", "T_AUDIT_LOG"),
                "062 must create IDX_LOG_USER_CREATEDATE_ID on T_AUDIT_LOG");

        // Index-only migration: no row may be added, removed or rewritten.
        Assertions.assertEquals(4, count(connection, "T_AUDIT_LOG", "LOG_ID_C like 'aud-%'"),
                "062 must not touch any audit row");
        Assertions.assertEquals(1, count(connection, "T_AUDIT_LOG",
                        "LOG_ID_C = 'aud-legacy' and LOG_CREATEDATE_D is null"),
                "062 must leave the legacy NULL-createdate row intact");

        assertKeysetOrder(connection, "aud-c", "aud-b", "aud-a");
        assertUserKeysetOrder(connection, "u-alice", "aud-c", "aud-a");
    }

    /**
     * The H2 hazard 056/057/059 guard against, applied to 062: H2 auto-commits DDL, so a run that
     * dies between the two CREATE INDEX statements leaves DB_VERSION at 61 with the FIRST index
     * already present. Without {@code if not exists} the operator's retry fails on "index already
     * exists" and the database is stuck at 61 permanently. Seed exactly that half-applied state and
     * prove the retry completes.
     */
    private static void runAuditIndexRetryScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 61);
        seedAuditRows(connection);

        try (Statement s = connection.createStatement()) {
            s.execute("create index IDX_LOG_CREATEDATE_ID on T_AUDIT_LOG (LOG_CREATEDATE_D desc, LOG_ID_C desc)");
        }
        connection.commit();
        Assertions.assertTrue(indexExists(connection, "IDX_LOG_CREATEDATE_ID", "T_AUDIT_LOG"),
                "the half-applied fixture must already carry the first index");
        Assertions.assertFalse(indexExists(connection, "IDX_LOG_USER_CREATEDATE_ID", "T_AUDIT_LOG"),
                "the half-applied fixture must NOT carry the second index");
        Assertions.assertEquals(61, dbVersion(connection),
                "a run that died between the two DDL statements leaves DB_VERSION at 61");

        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=61 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(62);
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(),
                "062 must be retry-safe: re-running it over an already-created index must not fail");
        Assertions.assertEquals(62, dbVersion(connection),
                "the retry must advance DB_VERSION to 62 rather than leaving the DB stuck at 61");
        Assertions.assertTrue(indexExists(connection, "IDX_LOG_CREATEDATE_ID", "T_AUDIT_LOG"),
                "the pre-existing index must still be present after the retry");
        Assertions.assertTrue(indexExists(connection, "IDX_LOG_USER_CREATEDATE_ID", "T_AUDIT_LOG"),
                "the retry must create the index the failed run never reached");
    }

    /**
     * Seed four audit rows: two owned by alice and one by bob with explicit timestamps (two of them
     * SHARING a timestamp, so the LOG_ID_C tie-break the composite indexes carry is genuinely
     * exercised), plus a legacy row with a NULL LOG_CREATEDATE_D. T_AUDIT_LOG carries no foreign key
     * on LOG_IDUSER_C, so no T_USER rows are required.
     */
    private static void seedAuditRows(Connection connection) throws Exception {
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_AUDIT_LOG (LOG_ID_C, LOG_IDUSER_C, LOG_IDENTITY_C, LOG_CLASSENTITY_C, LOG_TYPE_C, LOG_MESSAGE_C, LOG_CREATEDATE_D) values ('aud-a','u-alice','doc-1','Document','CREATE','oldest','2026-01-01 10:00:00')");
            s.executeUpdate("insert into T_AUDIT_LOG (LOG_ID_C, LOG_IDUSER_C, LOG_IDENTITY_C, LOG_CLASSENTITY_C, LOG_TYPE_C, LOG_MESSAGE_C, LOG_CREATEDATE_D) values ('aud-b','u-bob','doc-1','Document','UPDATE','tied','2026-01-02 10:00:00')");
            s.executeUpdate("insert into T_AUDIT_LOG (LOG_ID_C, LOG_IDUSER_C, LOG_IDENTITY_C, LOG_CLASSENTITY_C, LOG_TYPE_C, LOG_MESSAGE_C, LOG_CREATEDATE_D) values ('aud-c','u-alice','doc-2','Document','UPDATE','tied','2026-01-02 10:00:00')");
            s.executeUpdate("insert into T_AUDIT_LOG (LOG_ID_C, LOG_IDUSER_C, LOG_IDENTITY_C, LOG_CLASSENTITY_C, LOG_TYPE_C, LOG_MESSAGE_C, LOG_CREATEDATE_D) values ('aud-legacy','u-alice','doc-1','Document','CREATE','no timestamp',null)");
        }
        connection.commit();
    }

    /** Assert the global keyset order (create date desc, id desc) over the dated seeded rows. */
    private static void assertKeysetOrder(Connection connection, String... expectedIds) throws Exception {
        assertIdSequence(connection,
                "select LOG_ID_C from T_AUDIT_LOG where LOG_ID_C like 'aud-%' and LOG_CREATEDATE_D is not null"
                        + " order by LOG_CREATEDATE_D desc, LOG_ID_C desc",
                expectedIds);
    }

    /** Assert the per-user keyset order, the shape IDX_LOG_USER_CREATEDATE_ID serves. */
    private static void assertUserKeysetOrder(Connection connection, String userId, String... expectedIds)
            throws Exception {
        assertIdSequence(connection,
                "select LOG_ID_C from T_AUDIT_LOG where LOG_IDUSER_C = '" + userId + "'"
                        + " and LOG_ID_C like 'aud-%' and LOG_CREATEDATE_D is not null"
                        + " order by LOG_CREATEDATE_D desc, LOG_ID_C desc",
                expectedIds);
    }

    private static void assertIdSequence(Connection connection, String sql, String... expectedIds) throws Exception {
        List<String> actual = new java.util.ArrayList<>();
        try (Statement s = connection.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            while (rs.next()) {
                actual.add(rs.getString(1));
            }
        }
        Assertions.assertEquals(List.of(expectedIds), actual,
                "the keyset order must be unchanged by the 062 indexes; query: " + sql);
    }

    // --- migration 063 group-membership dedup + active-unique index (both dialects) ---------------

    @Test
    public void migration063DedupsAndEnforcesActiveMembershipH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration063groupdedup;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runGroupMembershipDedupScenario(connection);
        }
    }

    @Test
    public void migration063DedupsAndEnforcesActiveMembershipPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-063 dedup test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runGroupMembershipDedupScenario(connection);
            }
        }
    }

    @Test
    public void migration063IsRetrySafeAfterPartialApplicationH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration063retry;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runGroupMembershipRetryScenario(connection);
        }
    }

    @Test
    public void migration063IsRetrySafeAfterPartialApplicationPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-063 retry-safety test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runGroupMembershipRetryScenario(connection);
            }
        }
    }

    @Test
    public void migration063ResidualAbortGuardIsArmedH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:migration063guard;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runGroupMembershipAbortGuardScenario(connection);
        }
    }

    @Test
    public void migration063ResidualAbortGuardIsArmedPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the migration-063 abort-guard test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runGroupMembershipAbortGuardScenario(connection);
            }
        }
    }

    /**
     * Build the schema to v62 (immediately before 063), seed T_USER_GROUP POISONED with exactly the state
     * the #190 defect produces — a pair carrying THREE active rows, plus soft-deleted history for the same
     * pair, plus untouched single-membership and deleted-only pairs — then run ONLY the 063 step.
     *
     * <p>Asserts the whole repair contract: DB_VERSION advances to 63, the unique index exists, the
     * LOWEST UGP_ID_C of the duplicated pair stays active while its siblings are soft-deleted, the
     * pre-existing soft-deleted rows keep their ORIGINAL delete dates (history is never rewritten and a
     * historical duplicate never resurfaces), unrelated memberships are untouched, a fresh duplicate
     * ACTIVE insert is now rejected by the engine, and soft-delete-then-re-add still works under the new
     * index.</p>
     */
    private static void runGroupMembershipDedupScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 62);
        Assertions.assertEquals(62, dbVersion(connection), "fixture must be at db.version 62 before 063");
        Assertions.assertFalse(indexExists(connection, "IDX_USER_GROUP_ACTIVE", "T_USER_GROUP"),
                "the active-membership unique index must not exist before 063");

        seedPoisonedGroupMemberships(connection);
        Assertions.assertEquals(3, count(connection, "T_USER_GROUP",
                        "UGP_IDUSER_C = 'u-alice' and UGP_IDGROUP_C = 'g-eng' and UGP_DELETEDATE_D is null"),
                "the fixture must carry the defect's own state: three ACTIVE rows for one pair");

        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=62 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(63);
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(),
                "063 must run cleanly over a table that already holds duplicate active memberships");
        Assertions.assertEquals(63, dbVersion(connection), "063 must advance DB_VERSION to 63");
        Assertions.assertTrue(indexExists(connection, "IDX_USER_GROUP_ACTIVE", "T_USER_GROUP"),
                "063 must create IDX_USER_GROUP_ACTIVE on T_USER_GROUP");

        // Deterministic keeper: the LOWEST UGP_ID_C stays active, its siblings are soft-deleted.
        Assertions.assertEquals(1, count(connection, "T_USER_GROUP",
                        "UGP_IDUSER_C = 'u-alice' and UGP_IDGROUP_C = 'g-eng' and UGP_DELETEDATE_D is null"),
                "exactly one active row may survive per duplicated pair");
        Assertions.assertEquals(1, count(connection, "T_USER_GROUP",
                        "UGP_ID_C = 'ug-a1' and UGP_DELETEDATE_D is null"),
                "the lowest UGP_ID_C of the duplicated pair must stay ACTIVE");
        for (String softDeleted : new String[]{"ug-a2", "ug-a3"}) {
            Assertions.assertEquals(1, count(connection, "T_USER_GROUP",
                            "UGP_ID_C = '" + softDeleted + "' and UGP_DELETEDATE_D is not null"),
                    softDeleted + " must be soft-deleted by the dedup, not removed");
        }
        // No row is ever deleted: the duplicates survive as history.
        Assertions.assertEquals(3, count(connection, "T_USER_GROUP",
                        "UGP_IDUSER_C = 'u-alice' and UGP_IDGROUP_C = 'g-eng' and UGP_ID_C like 'ug-a%'"),
                "the dedup must SOFT-delete, leaving all three rows in place");

        // Pre-existing deleted history is untouched -- original delete dates, not the migration's.
        assertDeleteDate(connection, "ug-h1", java.sql.Timestamp.valueOf("2020-01-01 00:00:00"));
        assertDeleteDate(connection, "ug-h2", java.sql.Timestamp.valueOf("2020-01-02 00:00:00"));
        assertDeleteDate(connection, "ug-b2", java.sql.Timestamp.valueOf("2021-03-04 05:06:07"));

        // Unrelated memberships are untouched.
        Assertions.assertEquals(1, count(connection, "T_USER_GROUP",
                        "UGP_ID_C = 'ug-b1' and UGP_DELETEDATE_D is null"),
                "a pair with a single active row must be left active");
        Assertions.assertEquals(1, count(connection, "T_USER_GROUP",
                        "UGP_ID_C = 'admin-administrators' and UGP_DELETEDATE_D is null"),
                "the seeded admin membership must be left active");
        connection.commit();

        // The index now rejects a second ACTIVE row for a pair that already has one.
        boolean rejected = false;
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C) values ('ug-a4','u-alice','g-eng')");
        } catch (SQLException e) {
            rejected = e.getSQLState() != null && e.getSQLState().startsWith("23");
            connection.rollback();
        }
        Assertions.assertTrue(rejected,
                "after 063 a second ACTIVE membership for the same pair must be rejected by the engine");

        // ... but soft-delete-then-re-add still works (the constraint is active-only).
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_USER_GROUP set UGP_DELETEDATE_D = CURRENT_TIMESTAMP where UGP_ID_C = 'ug-a1'");
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C) values ('ug-a5','u-alice','g-eng')");
        }
        connection.commit();
        Assertions.assertEquals(1, count(connection, "T_USER_GROUP",
                        "UGP_ID_C = 'ug-a5' and UGP_DELETEDATE_D is null"),
                "removing a member and adding them again must be accepted under the active-only index");
    }

    /**
     * The H2 hazard 056/057/059/062 guard against, applied to 063: H2 auto-commits DDL, so a run that
     * dies partway leaves DB_VERSION at 62 with the earlier statements already committed. Seed exactly
     * that half-applied state — the dedup UPDATE plus the dialect's FIRST enforcement statement (H2: the
     * generated active-key column; PostgreSQL: the partial unique index, its only one) — and prove the
     * retry completes to 63 instead of failing on "already exists" and stranding the database at 62.
     */
    private static void runGroupMembershipRetryScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 62);
        seedPoisonedGroupMemberships(connection);

        boolean postgres = isPostgres(connection);
        try (Statement s = connection.createStatement()) {
            // Statement 1 of the script: the dedup. On H2 the following DDL's implicit commit is what
            // makes this survive the failed run; on PostgreSQL this models an operator's manual repair.
            s.executeUpdate("update T_USER_GROUP set UGP_DELETEDATE_D = CURRENT_TIMESTAMP where UGP_DELETEDATE_D is null and UGP_ID_C > (select min(dup.UGP_ID_C) from T_USER_GROUP dup where dup.UGP_DELETEDATE_D is null and dup.UGP_IDUSER_C = T_USER_GROUP.UGP_IDUSER_C and dup.UGP_IDGROUP_C = T_USER_GROUP.UGP_IDGROUP_C)");
            if (postgres) {
                s.execute("create unique index IDX_USER_GROUP_ACTIVE on T_USER_GROUP (UGP_IDUSER_C, UGP_IDGROUP_C) where UGP_DELETEDATE_D is null");
            } else {
                s.execute("alter table T_USER_GROUP add column UGP_IDUSER_ACTIVE_C varchar(36) generated always as (case when UGP_DELETEDATE_D is null then UGP_IDUSER_C else null end)");
            }
        }
        connection.commit();
        Assertions.assertEquals(62, dbVersion(connection),
                "a run that died mid-script leaves DB_VERSION at 62");
        if (postgres) {
            Assertions.assertTrue(indexExists(connection, "IDX_USER_GROUP_ACTIVE", "T_USER_GROUP"),
                    "the half-applied PostgreSQL fixture must already carry the partial unique index");
        } else {
            Assertions.assertTrue(columnExists(connection, "T_USER_GROUP", "UGP_IDUSER_ACTIVE_C"),
                    "the half-applied H2 fixture must already carry the generated active-key column");
            Assertions.assertFalse(indexExists(connection, "IDX_USER_GROUP_ACTIVE", "T_USER_GROUP"),
                    "the half-applied H2 fixture must NOT carry the unique index yet");
        }

        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=62 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(63);
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(),
                "063 must be retry-safe: re-running it over already-applied statements must not fail");
        Assertions.assertEquals(63, dbVersion(connection),
                "the retry must advance DB_VERSION to 63 rather than leaving the DB stuck at 62");
        Assertions.assertTrue(indexExists(connection, "IDX_USER_GROUP_ACTIVE", "T_USER_GROUP"),
                "the retry must leave the active-membership unique index in place");
        Assertions.assertEquals(1, count(connection, "T_USER_GROUP",
                        "UGP_IDUSER_C = 'u-alice' and UGP_IDGROUP_C = 'g-eng' and UGP_DELETEDATE_D is null"),
                "the retry must not re-duplicate or over-delete the deduplicated pair");
    }

    /**
     * The residual abort guard (statement 2, mirroring dbupdate-050-0.sql:6) must be genuinely ARMED on
     * both dialects, not a silent no-op: run the REAL guard line — read from the shipped migration so the
     * test cannot drift from it — against a still-duplicated table and assert it fails. In a real upgrade
     * the dedup above it resolves everything, so this state is unreachable; the guard exists so that if it
     * ever did not, the upgrade aborts and rolls back instead of dying halfway through the index DDL.
     */
    private static void runGroupMembershipAbortGuardScenario(Connection connection) throws Exception {
        buildSchemaToVersion(connection, 62);
        seedPoisonedGroupMemberships(connection);

        String guard = migrationLineStartingWith(63, "insert into T_CONFIG");
        boolean aborted = false;
        try (Statement s = connection.createStatement()) {
            s.executeUpdate(guard);
        } catch (SQLException expected) {
            aborted = true;
        }
        connection.rollback();
        Assertions.assertTrue(aborted,
                "the 063 residual guard must ABORT while duplicate active memberships remain");

        // And it is a harmless no-op once nothing is duplicated.
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_USER_GROUP set UGP_DELETEDATE_D = CURRENT_TIMESTAMP where UGP_ID_C in ('ug-a2','ug-a3')");
            s.executeUpdate(guard);
        }
        connection.commit();
    }

    /**
     * Seed T_USER_GROUP with the #190 defect's own state: a pair with THREE active rows (ug-a1..ug-a3,
     * so the keeper rule is exercised beyond a coin flip) plus TWO soft-deleted history rows for that same
     * pair carrying distinct original delete dates, a pair with a single active row, and a pair with only
     * a soft-deleted row. T_USER_GROUP carries no foreign keys, so no T_USER/T_GROUP rows are needed.
     */
    private static void seedPoisonedGroupMemberships(Connection connection) throws Exception {
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C) values ('ug-a1','u-alice','g-eng')");
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C) values ('ug-a2','u-alice','g-eng')");
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C) values ('ug-a3','u-alice','g-eng')");
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C, UGP_DELETEDATE_D) values ('ug-h1','u-alice','g-eng','2020-01-01 00:00:00')");
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C, UGP_DELETEDATE_D) values ('ug-h2','u-alice','g-eng','2020-01-02 00:00:00')");
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C) values ('ug-b1','u-bob','g-eng')");
            s.executeUpdate("insert into T_USER_GROUP (UGP_ID_C, UGP_IDUSER_C, UGP_IDGROUP_C, UGP_DELETEDATE_D) values ('ug-b2','u-bob','g-ops','2021-03-04 05:06:07')");
        }
        connection.commit();
    }

    /** Assert a membership row's delete date is exactly the expected instant (history must not be rewritten). */
    private static void assertDeleteDate(Connection connection, String membershipId, java.sql.Timestamp expected)
            throws Exception {
        try (Statement s = connection.createStatement();
             ResultSet rs = s.executeQuery(
                     "select UGP_DELETEDATE_D from T_USER_GROUP where UGP_ID_C = '" + membershipId + "'")) {
            Assertions.assertTrue(rs.next(), "membership " + membershipId + " must exist");
            Assertions.assertEquals(expected, rs.getTimestamp(1),
                    "063 must leave the pre-existing delete date of " + membershipId + " untouched");
        }
    }

    // --- 071 comparable metadata numbers: populated upgrade, startup backfill, later writes ----------

    @Test
    public void migration071KeepsValuesAndBackfillNumbersThemH2() throws Exception {
        String url = "jdbc:h2:mem:metadatanumber071;DB_CLOSE_DELAY=-1";
        try (Connection connection = DriverManager.getConnection(url, "sa", "")) {
            connection.setAutoCommit(false);
            runMetadataNumberScenario(connection, url, "sa", "");
        }
    }

    @Test
    public void migration071KeepsValuesAndBackfillNumbersThemPostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the 071 scenario");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runMetadataNumberScenario(connection, postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword());
            }
        }
    }

    /**
     * Upgrade a populated metadata table, run the real startup backfill over it, then write to it again.
     *
     * <p>The two 4,000-character values (random ASCII, and random 3-byte characters, so neither compresses
     * to fit) are in none of the new indexes. They are here to fail the day somebody indexes the value
     * itself: a B-tree entry that large is refused by PostgreSQL, at the upgrade or at a later save.
     */
    private static void runMetadataNumberScenario(Connection connection, String url, String user, String password) throws Exception {
        java.util.Random random = new java.util.Random(71);
        String ascii = randomText(random, '!', '~');
        String multiByte = randomText(random, '\u4e00', '\u9fff');

        buildSchemaToVersion(connection, 70);
        try (Statement s = connection.createStatement()) {
            for (String type : List.of("INTEGER", "FLOAT", "DATE", "STRING")) {
                s.executeUpdate("insert into T_METADATA (MET_ID_C, MET_NAME_C, MET_TYPE_C) values ('" + type + "', '" + type + "', '" + type + "')");
            }
            for (String id : List.of("doc-live", "doc-trashed")) {
                s.executeUpdate("insert into T_DOCUMENT (DOC_ID_C, DOC_IDUSER_C, DOC_TITLE_C, DOC_CREATEDATE_D, DOC_UPDATEDATE_D, DOC_LANGUAGE_C)"
                        + " values ('" + id + "', 'admin', 'Populated', NOW(), NOW(), 'eng')");
            }
            s.executeUpdate("update T_DOCUMENT set DOC_DELETEDATE_D = NOW() where DOC_ID_C = 'doc-trashed'");
        }
        java.util.Map<String, String> values = new java.util.LinkedHashMap<>();
        values.put("INTEGER", "-42");
        values.put("FLOAT", "1.5e3");
        values.put("DATE", "1782864000000");
        values.put("STRING", ascii);
        for (java.util.Map.Entry<String, String> entry : values.entrySet()) {
            insertMetadataValue(connection, "live-" + entry.getKey(), "doc-live", entry.getKey(), entry.getValue());
        }
        insertMetadataValue(connection, "multibyte", "doc-trashed", "STRING", multiByte);
        insertMetadataValue(connection, "trashed-INTEGER", "doc-trashed", "INTEGER", "7");
        insertMetadataValue(connection, "unreadable", "doc-trashed", "DATE", "yesterday");
        insertMetadataValue(connection, "nan", "doc-trashed", "FLOAT", "NaN");
        insertMetadataValue(connection, "empty", "doc-trashed", "FLOAT", null);
        connection.commit();

        upgradeTo71(connection);
        Assertions.assertEquals(9, count(connection, "T_DOCUMENT_METADATA", "DME_NUMBER_N is null"),
                "the upgrade itself fills nothing and loses no row");
        Assertions.assertEquals(ascii, metadataColumn(connection, "live-STRING", "DME_VALUE_C"));
        Assertions.assertEquals(multiByte, metadataColumn(connection, "multibyte", "DME_VALUE_C"));
        connection.commit();

        Assertions.assertEquals(4, runBackfill(connection, url, user, password), "the first run fills the four readable values");
        Assertions.assertEquals(-42d, metadataColumn(connection, "live-INTEGER", "DME_NUMBER_N"));
        Assertions.assertEquals(1500d, metadataColumn(connection, "live-FLOAT", "DME_NUMBER_N"));
        Assertions.assertEquals(1782864000000d, metadataColumn(connection, "live-DATE", "DME_NUMBER_N"));
        Assertions.assertEquals(7d, metadataColumn(connection, "trashed-INTEGER", "DME_NUMBER_N"));
        Assertions.assertEquals(5, count(connection, "T_DOCUMENT_METADATA", "DME_NUMBER_N is null"));
        connection.commit();
        Assertions.assertEquals(0, runBackfill(connection, url, user, password), "the second run writes nothing");

        // Written again after the upgrade: the large values must still be accepted with the indexes in place.
        String otherMultiByte = randomText(random, '\u4e00', '\u9fff');
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "update T_DOCUMENT_METADATA set DME_VALUE_C = ? where DME_ID_C in ('live-STRING', 'multibyte')")) {
            ps.setString(1, otherMultiByte);
            Assertions.assertEquals(2, ps.executeUpdate());
        }
        connection.commit();
        Assertions.assertEquals(otherMultiByte, metadataColumn(connection, "live-STRING", "DME_VALUE_C"));

        // A run that died after the DDL leaves DB_VERSION at 70. The retry must pass and keep the numbers.
        try (Statement s = connection.createStatement()) {
            s.executeUpdate("update T_CONFIG set CFG_VALUE_C = '70' where CFG_ID_C = 'DB_VERSION'");
        }
        connection.commit();
        upgradeTo71(connection);
        Assertions.assertEquals(4, count(connection, "T_DOCUMENT_METADATA", "DME_NUMBER_N is not null"));
    }

    private static void upgradeTo71(Connection connection) throws Exception {
        DbOpenHelper helper = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run; DB_VERSION=70 is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(71);
            }
        };
        helper.open();
        Assertions.assertTrue(helper.getExceptions().isEmpty(), "071 must run cleanly");
        Assertions.assertEquals(71, dbVersion(connection));
    }

    /** The real startup backfill, through an entity manager on the migrated database. */
    private static int runBackfill(Connection connection, String url, String user, String password) throws Exception {
        java.util.Map<String, Object> properties = java.util.Map.of(
                "hibernate.connection.driver_class", isPostgres(connection) ? "org.postgresql.Driver" : "org.h2.Driver",
                "hibernate.dialect", "org.hibernate.dialect." + (isPostgres(connection) ? "PostgreSQLDialect" : "H2Dialect"),
                "hibernate.connection.url", url,
                "hibernate.connection.username", user,
                "hibernate.connection.password", password,
                "hibernate.connection.pool_size", "2");
        connection.commit();
        try (EntityManagerFactory emf = Persistence.createEntityManagerFactory("transactions-optional", properties);
             EntityManager em = emf.createEntityManager()) {
            ThreadLocalContext.get().setEntityManager(em);
            em.getTransaction().begin();
            int filled = MetadataNumberBackfillUtil.backfillNumbers();
            em.getTransaction().commit();
            return filled;
        } finally {
            ThreadLocalContext.cleanup();
        }
    }

    private static void insertMetadataValue(Connection connection, String id, String documentId, String definitionId, String value)
            throws Exception {
        try (java.sql.PreparedStatement ps = connection.prepareStatement(
                "insert into T_DOCUMENT_METADATA (DME_ID_C, DME_IDDOCUMENT_C, DME_IDMETADATA_C, DME_VALUE_C) values (?, ?, ?, ?)")) {
            ps.setString(1, id);
            ps.setString(2, documentId);
            ps.setString(3, definitionId);
            ps.setString(4, value);
            ps.executeUpdate();
        }
    }

    private static Object metadataColumn(Connection connection, String id, String column) throws Exception {
        try (Statement s = connection.createStatement(); ResultSet rs = s.executeQuery(
                "select " + column + " from T_DOCUMENT_METADATA where DME_ID_C = '" + id + "'")) {
            Assertions.assertTrue(rs.next(), "metadata value must have survived: " + id);
            return rs.getObject(1);
        }
    }

    /** 4,000 characters, the column's maximum, drawn uniformly from a range. */
    private static String randomText(java.util.Random random, char first, char last) {
        StringBuilder sb = new StringBuilder(4000);
        for (int i = 0; i < 4000; i++) {
            sb.append((char) (first + random.nextInt(last - first + 1)));
        }
        return sb.toString();
    }

    /** The migration that creates the device tables. */
    private static final int DEVICE_VERSION = 73;

    private static void assertDeviceTables(Connection connection) throws Exception {
        Assertions.assertTrue(columnExists(connection, "T_AUTHENTICATION_TOKEN", "AUT_SIGNINDATE_D"),
                "073 must add the AUT_SIGNINDATE_D column to T_AUTHENTICATION_TOKEN");
        Assertions.assertEquals(0, count(connection, "T_DEVICE_TOKEN", "1 = 1"), "073 must not seed any device token");
        Assertions.assertEquals(0, count(connection, "T_DEVICE_CODE", "1 = 1"), "073 must not seed any device code");
        Assertions.assertTrue(indexExists(connection, "IDX_DTK_TOKENHASH_C", "T_DEVICE_TOKEN"));
        Assertions.assertTrue(indexExists(connection, "IDX_DTK_IDUSER_C", "T_DEVICE_TOKEN"));
        Assertions.assertTrue(indexExists(connection, "IDX_DCD_CODEHASH_C", "T_DEVICE_CODE"));
    }

    /**
     * DDL auto-commits on H2, so an upgrade that stopped half-way starts the script again on tables that
     * already exist.
     */
    private static void runDeviceMigrationTwice(Connection connection) throws Exception {
        buildSchemaToVersion(connection, DEVICE_VERSION);
        assertDeviceTables(connection);

        DbOpenHelper again = new DbOpenHelper(connection) {
            @Override
            public void onCreate() {
                throw new IllegalStateException("onCreate must not run when DB_VERSION is present");
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                executeAllScript(DEVICE_VERSION);
            }
        };
        again.open();
        Assertions.assertTrue(again.getExceptions().isEmpty(), "the second run must not fail");
        Assertions.assertEquals(DEVICE_VERSION, dbVersion(connection));
        assertDeviceTables(connection);
    }

    @Test
    public void deviceMigrationRunsTwiceH2() throws Exception {
        try (Connection connection = DriverManager.getConnection(
                "jdbc:h2:mem:devicemigration;DB_CLOSE_DELAY=-1", "sa", "")) {
            connection.setAutoCommit(false);
            runDeviceMigrationTwice(connection);
        }
    }

    @Test
    public void deviceMigrationRunsTwicePostgres() throws Exception {
        Assumptions.assumeTrue(DockerClientFactory.instance().isDockerAvailable(),
                "Docker not available; skipping the PostgreSQL flavour of the device-migration test");
        try (PostgreSQLContainer<?> postgres = new PostgreSQLContainer<>("postgres:17")) {
            postgres.start();
            try (Connection connection = DriverManager.getConnection(
                    postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
                connection.setAutoCommit(false);
                runDeviceMigrationTwice(connection);
            }
        }
    }

    /** Read the single statement line of a shipped migration script that starts with the given prefix. */
    private static String migrationLineStartingWith(int version, String prefix) throws Exception {
        // Locale.ROOT: this is a classpath resource path, not human-facing output. A default-locale
        // format renders non-ASCII digits on ar/fa/… hosts and the lookup finds nothing.
        String resource = String.format(Locale.ROOT, "/db/update/dbupdate-%03d-0.sql", version);
        try (InputStream is = TestPopulatedMigration.class.getResourceAsStream(resource)) {
            Assertions.assertNotNull(is, "migration script must be on the classpath: " + resource);
            String script = new String(is.readAllBytes(), java.nio.charset.StandardCharsets.UTF_8);
            for (String line : script.split("\n")) {
                if (line.startsWith(prefix)) {
                    return line;
                }
            }
        }
        throw new AssertionError("no statement starting with '" + prefix + "' in " + resource);
    }

    /** True when the connection targets PostgreSQL (else H2). */
    private static boolean isPostgres(Connection connection) throws Exception {
        String product = connection.getMetaData().getDatabaseProductName();
        return product != null && product.toLowerCase().contains("postgres");
    }

    /** Case-insensitive column existence probe (H2 stores identifiers uppercase, PostgreSQL lowercase). */
    private static boolean columnExists(Connection connection, String table, String column) throws Exception {
        return scalarCount(connection,
                "select count(*) from information_schema.columns where upper(table_name) = upper('" + table
                        + "') and upper(column_name) = upper('" + column + "')") > 0;
    }

    /**
     * Build the schema up to {@link #SEED_VERSION} by running the real migration scripts
     * 0..36 in order, exactly as production would have reached that state.
     */
    private static void buildSchemaToSeedVersion(Connection connection) throws Exception {
        // Confirm the configured current version really is >= 39 so this test exercises the
        // real destructive migrations 037-039 rather than a no-op.
        int currentVersion = Integer.parseInt(ConfigUtil.getConfigBundle().getString("db.version"));
        Assertions.assertTrue(currentVersion >= TARGET_VERSION,
                "configured db.version must be >= " + TARGET_VERSION + " for this test to exercise 037-039");

        // Drive open() but CAP the upgrade at SEED_VERSION: open() initialises the internal
        // statement and runs onCreate (no DB_VERSION yet) then onUpgrade(0, currentVersion);
        // we ignore its newVersion and stop at 36, leaving the schema at exactly v36.
        DbOpenHelper builder = new DbOpenHelper(connection) {
            @Override
            public void onCreate() throws Exception {
                executeAllScript(0);
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                int cap = Math.min(newVersion, SEED_VERSION);
                for (int version = oldVersion + 1; version <= cap; version++) {
                    executeAllScript(version);
                }
            }
        };
        builder.open();
        Assertions.assertTrue(builder.getExceptions().isEmpty(), "building the v36 fixture schema must run cleanly");
        Assertions.assertEquals(SEED_VERSION, dbVersion(connection), "fixture schema must be at db.version 36");
    }

    /**
     * Build the schema up to an arbitrary {@code targetVersion} by running the real migration
     * scripts {@code 0..targetVersion} in order (onCreate for script 0, then each upgrade step).
     * Used by the migration-050 abort test to reach the state immediately before 050.
     */
    private static void buildSchemaToVersion(Connection connection, int targetVersion) throws Exception {
        DbOpenHelper builder = new DbOpenHelper(connection) {
            @Override
            public void onCreate() throws Exception {
                executeAllScript(0);
            }

            @Override
            public void onUpgrade(int oldVersion, int newVersion) throws Exception {
                int cap = Math.min(newVersion, targetVersion);
                for (int version = oldVersion + 1; version <= cap; version++) {
                    executeAllScript(version);
                }
            }
        };
        builder.open();
        Assertions.assertTrue(builder.getExceptions().isEmpty(),
                "building the v" + targetVersion + " fixture schema must run cleanly");
        Assertions.assertEquals(targetVersion, dbVersion(connection),
                "fixture schema must be at db.version " + targetVersion);
    }

    /**
     * Insert representative rows: retired tables (route*, vocabulary, LDAP config) and
     * retained tables (user, document, tag, document-tag, file, acls, config) with FKs.
     */
    private static void seedPopulatedDatabase(Connection connection) throws Exception {
        try (Statement s = connection.createStatement()) {
            // Retained users (reuse the seeded role 'user'). Columns dropped by earlier
            // migrations (locale/theme/firstconnection) are gone at v36; storage/onboarding
            // columns have defaults.
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('u-alice','user','alice','x','alice@localhost',NOW(),'pk-a')");
            s.executeUpdate("insert into T_USER (USE_ID_C, USE_IDROLE_C, USE_USERNAME_C, USE_PASSWORD_C, USE_EMAIL_C, USE_CREATEDATE_D, USE_PRIVATEKEY_C) values ('u-bob','user','bob','x','bob@localhost',NOW(),'pk-b')");

            // A session that is signed in during the upgrade.
            s.executeUpdate("insert into T_AUTHENTICATION_TOKEN (AUT_ID_C, AUT_IDUSER_C, AUT_LONGLASTED_B, AUT_CREATIONDATE_D) values ('session-1','u-alice',true,timestamp '2026-01-02 03:04:05')");

            // Retained document + file owned by alice.
            s.executeUpdate("insert into T_DOCUMENT (DOC_ID_C, DOC_IDUSER_C, DOC_TITLE_C, DOC_CREATEDATE_D, DOC_UPDATEDATE_D, DOC_LANGUAGE_C) values ('doc-1','u-alice','Retained doc',NOW(),NOW(),'eng')");
            s.executeUpdate("insert into T_FILE (FIL_ID_C, FIL_IDDOC_C, FIL_IDUSER_C, FIL_MIMETYPE_C, FIL_CREATEDATE_D) values ('file-1','doc-1','u-alice','application/pdf',NOW())");

            // Retained tag + document-tag link.
            s.executeUpdate("insert into T_TAG (TAG_ID_C, TAG_IDUSER_C, TAG_NAME_C, TAG_CREATEDATE_D) values ('tag-1','u-alice','Retained tag',NOW())");
            s.executeUpdate("insert into T_DOCUMENT_TAG (DOT_ID_C, DOT_IDDOCUMENT_C, DOT_IDTAG_C) values ('dt-1','doc-1','tag-1')");

            // Retired: route model, route (attached to the retained doc), route step.
            s.executeUpdate("insert into T_ROUTE_MODEL (RTM_ID_C, RTM_NAME_C, RTM_STEPS_C, RTM_CREATEDATE_D) values ('rtm-1','Review model','[]',NOW())");
            s.executeUpdate("insert into T_ROUTE (RTE_ID_C, RTE_IDDOCUMENT_C, RTE_NAME_C, RTE_CREATEDATE_D) values ('rte-1','doc-1','Review route',NOW())");
            s.executeUpdate("insert into T_ROUTE_STEP (RTP_ID_C, RTP_IDROUTE_C, RTP_NAME_C, RTP_TYPE_C, RTP_IDTARGET_C, RTP_ORDER_N, RTP_CREATEDATE_D) values ('rtp-1','rte-1','Step 1','VALIDATE','u-bob',0,NOW())");

            // Retired: vocabulary.
            s.executeUpdate("insert into T_VOCABULARY (VOC_ID_C, VOC_NAME_C, VOC_VALUE_C, VOC_ORDER_N) values ('voc-1','coffee','arabica',0)");

            // ACLs: a ROUTING-type (deleted by 037), a route-model-scoped (deleted by 037),
            // and a retained USER-type acl on the retained document (must survive).
            s.executeUpdate("insert into T_ACL (ACL_ID_C, ACL_PERM_C, ACL_SOURCEID_C, ACL_TARGETID_C, ACL_TYPE_C) values ('acl-routing-1','READ','doc-1','u-bob','ROUTING')");
            s.executeUpdate("insert into T_ACL (ACL_ID_C, ACL_PERM_C, ACL_SOURCEID_C, ACL_TARGETID_C, ACL_TYPE_C) values ('acl-rtm-1','READ','rtm-1','u-bob','USER')");
            s.executeUpdate("insert into T_ACL (ACL_ID_C, ACL_PERM_C, ACL_SOURCEID_C, ACL_TARGETID_C, ACL_TYPE_C) values ('acl-user-1','READ','doc-1','u-alice','USER')");

            // Retired: LDAP_* config rows (written at runtime in production; seeded here).
            s.executeUpdate("insert into T_CONFIG (CFG_ID_C, CFG_VALUE_C) values ('LDAP_ENABLED','true')");
            s.executeUpdate("insert into T_CONFIG (CFG_ID_C, CFG_VALUE_C) values ('LDAP_HOST','ldap.example.com')");
        }
    }

    // --- query helpers -------------------------------------------------------

    private static int count(Connection connection, String table) throws Exception {
        return scalarCount(connection, "select count(*) from " + table);
    }

    private static int count(Connection connection, String table, String where) throws Exception {
        return scalarCount(connection, "select count(*) from " + table + " where " + where);
    }

    private static int countLdapConfig(Connection connection) throws Exception {
        return scalarCount(connection, "select count(*) from T_CONFIG where CFG_ID_C like 'LDAP\\_%' escape '\\'");
    }

    private static int scalarCount(Connection connection, String sql) throws Exception {
        try (Statement s = connection.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            Assertions.assertTrue(rs.next(), "count query returned no row: " + sql);
            return rs.getInt(1);
        }
    }

    /**
     * The value of a T_CONFIG row, or null when the row is absent.
     */
    private static String configValue(Connection connection, String key) throws Exception {
        try (Statement s = connection.createStatement();
             ResultSet rs = s.executeQuery("select CFG_VALUE_C from T_CONFIG where CFG_ID_C = '" + key + "'")) {
            return rs.next() ? rs.getString(1) : null;
        }
    }

    private static int dbVersion(Connection connection) throws Exception {
        try (Statement s = connection.createStatement();
             ResultSet rs = s.executeQuery("select CFG_VALUE_C from T_CONFIG where CFG_ID_C = 'DB_VERSION'")) {
            Assertions.assertTrue(rs.next(), "DB_VERSION row must exist");
            return Integer.parseInt(rs.getString(1));
        }
    }

    /**
     * Transaction-safe existence check. A SELECT against a dropped table aborts the current
     * PostgreSQL transaction ("current transaction is aborted"), poisoning every subsequent
     * query. Probing information_schema instead never throws for a missing table, so the
     * transaction stays clean. Case-insensitive to cover both dialects: H2 stores identifiers
     * uppercase, PostgreSQL lowercase.
     */
    private static boolean tableExists(Connection connection, String table) throws Exception {
        return scalarCount(connection,
                "select count(*) from information_schema.tables where upper(table_name) = upper('" + table + "')") > 0;
    }

    /**
     * Dialect-agnostic index existence probe via JDBC {@link java.sql.DatabaseMetaData#getIndexInfo},
     * which normalises the H2 (uppercase) / PostgreSQL (lowercase) identifier-case difference for us.
     * getIndexInfo requires the table name in the driver's stored case, so probe both.
     */
    private static boolean indexExists(Connection connection, String indexName) throws Exception {
        return indexExists(connection, indexName, "T_DOCUMENT_TAG");
    }

    /** As {@link #indexExists(Connection, String)} but probes an arbitrary table (both case variants). */
    private static boolean indexExists(Connection connection, String indexName, String table) throws Exception {
        for (String tableName : new String[]{table.toUpperCase(), table.toLowerCase()}) {
            try (ResultSet rs = connection.getMetaData().getIndexInfo(null, null, tableName, false, false)) {
                while (rs.next()) {
                    String name = rs.getString("INDEX_NAME");
                    if (name != null && name.equalsIgnoreCase(indexName)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }
}
