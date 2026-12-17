package com.sismics.util.jpa;

import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.criteria.DocumentCriteria;
import com.sismics.docs.core.dao.dto.DocumentDto;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.util.indexing.LuceneIndexingHandler;
import com.sismics.docs.core.util.jpa.PaginatedList;
import com.sismics.docs.core.util.jpa.PaginatedLists;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import jakarta.persistence.EntityTransaction;
import jakarta.persistence.Persistence;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Properties;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Collectors;

/**
 * title: search must ignore the case of non-ASCII letters on a PostgreSQL database created with
 * the C locale, the configuration a user already runs (#291): there {@code lower()} folds only
 * A-Z, so "title:überweisung" would miss "Überweisung Miete".
 *
 * <p>The CI PostgreSQL container uses {@code en_US.utf8} and H2 folds case in Java, so neither can
 * show the miss; this test boots its own clusters. A second, SQL_ASCII cluster covers the database
 * that has no Unicode-aware collation to fold with: the search must still run there.
 *
 * <p>Skipped automatically when Docker is unavailable (mirrors TestMetadataDaoCollationPostgres).
 */
@Testcontainers(disabledWithoutDocker = true)
public class TestTitleSearchCollationPostgres {
    @Container
    private static final PostgreSQLContainer<?> POSTGRES_C_UTF8 = new PostgreSQLContainer<>("postgres:17")
            .withEnv("POSTGRES_INITDB_ARGS", "--encoding=UTF8 --lc-collate=C --lc-ctype=C");

    @Container
    private static final PostgreSQLContainer<?> POSTGRES_SQL_ASCII = new PostgreSQLContainer<>("postgres:17")
            .withEnv("POSTGRES_INITDB_ARGS", "--encoding=SQL_ASCII --lc-collate=C --lc-ctype=C");

    private static final List<String> TITLES = List.of("Überweisung Miete", "Rechnung Hornbach 2024", "Äpfel und Birnen");

    private static EntityManagerFactory utf8Emf;

    private static EntityManagerFactory sqlAsciiEmf;

    @BeforeAll
    public static void bootSchemas() throws Exception {
        utf8Emf = boot(POSTGRES_C_UTF8, "UTF8");
        sqlAsciiEmf = boot(POSTGRES_SQL_ASCII, "SQL_ASCII");
    }

    @AfterAll
    public static void closeEmfs() {
        for (EntityManagerFactory emf : new EntityManagerFactory[] {utf8Emf, sqlAsciiEmf}) {
            if (emf != null) {
                emf.close();
            }
        }
    }

    private static EntityManagerFactory boot(PostgreSQLContainer<?> postgres, String expectedEncoding) throws Exception {
        try (Connection connection = DriverManager.getConnection(
                postgres.getJdbcUrl(), postgres.getUsername(), postgres.getPassword())) {
            // Positive control on the fixture: with a Unicode-aware ctype lower() already folds
            // "Ü", and the assertions below would pass for the wrong reason.
            try (Statement statement = connection.createStatement();
                 ResultSet resultSet = statement.executeQuery(
                         "select datctype, getdatabaseencoding(), lower('Ü') = 'Ü' from pg_database where datname = current_database()")) {
                Assertions.assertTrue(resultSet.next(), "the current database must be readable");
                Assertions.assertEquals("C", resultSet.getString(1), "the fixture needs a C-ctype database");
                Assertions.assertEquals(expectedEncoding, resultSet.getString(2));
                Assertions.assertTrue(resultSet.getBoolean(3), "lower() must leave non-ASCII letters alone on this database");
            }

            connection.setAutoCommit(false);
            DbOpenHelper helper = new DbOpenHelper(connection) {
                @Override
                public void onCreate() throws Exception {
                    executeAllScript(0);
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
                    "migrations must run cleanly on Postgres before the test");
            connection.commit();
        }

        Properties props = new Properties();
        props.put("hibernate.connection.driver_class", "org.postgresql.Driver");
        props.put("hibernate.dialect", "org.hibernate.dialect.PostgreSQLDialect");
        props.put("hibernate.connection.url", postgres.getJdbcUrl());
        props.put("hibernate.connection.username", postgres.getUsername());
        props.put("hibernate.connection.password", postgres.getPassword());
        props.put("hibernate.hbm2ddl.auto", "");
        props.put("hibernate.show_sql", "false");
        return Persistence.createEntityManagerFactory("transactions-optional", props);
    }

    /**
     * Runs the body in a transaction of the given database that is always rolled back, so the
     * documents never outlive the test.
     */
    private static <T> T inRolledBackTransaction(EntityManagerFactory emf, Supplier<T> body) {
        EntityManager em = emf.createEntityManager();
        ThreadLocalContext.get().setEntityManager(em);
        EntityTransaction tx = em.getTransaction();
        tx.begin();
        try {
            return body.get();
        } finally {
            if (tx.isActive()) {
                tx.rollback();
            }
            em.close();
            ThreadLocalContext.get().setEntityManager(null);
        }
    }

    private static void createDocuments() {
        for (String title : TITLES) {
            Document document = new Document();
            document.setUserId("admin");
            document.setLanguage("deu");
            document.setTitle(title);
            document.setCreateDate(new Date());
            new DocumentDao().create(document, "admin");
        }
        // The search runs a native query, so the pending inserts must be in the database first.
        ThreadLocalContext.get().getEntityManager().flush();
    }

    private static Set<String> searchTitles(String... titleTerms) {
        DocumentCriteria criteria = new DocumentCriteria();
        // "admin" skips the ACL check, so the search is not filtered by ACL rows this test does not seed.
        criteria.setTargetIdList(List.of("admin"));
        criteria.getTitleList().addAll(List.of(titleTerms));
        PaginatedList<DocumentDto> paginatedList = PaginatedLists.create();
        try {
            new LuceneIndexingHandler().findByCriteria(paginatedList, new ArrayList<>(), criteria, null);
        } catch (Exception e) {
            throw new AssertionError("the title search must run", e);
        }
        return paginatedList.getResultList().stream().map(DocumentDto::getTitle).collect(Collectors.toSet());
    }

    @Test
    public void testNonAsciiCaseIsIgnoredOnCLocaleUtf8() {
        inRolledBackTransaction(utf8Emf, () -> {
            createDocuments();
            Assertions.assertEquals(Set.of("Rechnung Hornbach 2024"), searchTitles("rechnung"));
            Assertions.assertEquals(Set.of("Überweisung Miete"), searchTitles("überweisung"));
            Assertions.assertEquals(Set.of("Überweisung Miete"), searchTitles("ÜBERWEISUNG"));
            Assertions.assertEquals(Set.of("Äpfel und Birnen"), searchTitles("äpfel", "BIRNEN"));
            // The LIKE escape still holds once the column is folded with another collation.
            Assertions.assertEquals(Set.of(), searchTitles("_berweisung"));
            return null;
        });
    }

    @Test
    public void testSearchStillRunsWithoutUnicodeCollation() {
        inRolledBackTransaction(sqlAsciiEmf, () -> {
            createDocuments();
            Assertions.assertEquals(Set.of("Rechnung Hornbach 2024"), searchTitles("RECHNUNG"));
            // A SQL_ASCII database stores bytes with no known encoding, so nothing can fold "Ü"
            // there; the same-case term must still be found.
            Assertions.assertEquals(Set.of("Überweisung Miete"), searchTitles("Überweisung"));
            return null;
        });
    }
}
