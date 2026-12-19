package com.sismics.docs.rest.document;

import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.docs.rest.BaseJerseyTest;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.persistence.EntityManager;
import jakarta.persistence.Query;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.Invocation;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;

/**
 * {@code POST /document/{id}} with {@code partial=true}. Every "kept" claim is asserted on the raw
 * rows: the REST response converts stored text to typed values and leaves unset ones out, so it cannot
 * tell an empty string from a missing value, or an untouched row from a rewritten one.
 */
public class TestDocumentPartialSave extends BaseJerseyTest {
    private static final String COOKIE = TokenBasedSecurityFilter.COOKIE_NAME;

    /** A description stored before descriptions were sanitized: sanitizing it would drop the address. */
    private static final String RAW_DESCRIPTION = "Meier & Co <info@example.com>";

    private static final List<String> DOCUMENT_COLUMNS = List.of(
            "DOC_TITLE_C", "DOC_LANGUAGE_C", "DOC_DESCRIPTION_C", "DOC_SUBJECT_C", "DOC_IDENTIFIER_C",
            "DOC_PUBLISHER_C", "DOC_FORMAT_C", "DOC_SOURCE_C", "DOC_TYPE_C", "DOC_COVERAGE_C",
            "DOC_RIGHTS_C", "DOC_CREATEDATE_D", "DOC_IDUSER_C", "DOC_IDFILE_C", "DOC_IDFILECOVER_C",
            "DOC_DELETEDATE_D");

    private final List<String> metadataIds = new ArrayList<>();

    /** Metadata definitions are global: leaving them behind would inflate other tests' documents. */
    @AfterEach
    public void deleteMetadataDefinitions() {
        for (String metadataId : metadataIds) {
            target().path("/metadata/" + metadataId).request().cookie(COOKIE, adminToken())
                    .delete(JsonObject.class);
        }
    }

    // ---- raw rows --------------------------------------------------------------------------------

    private static void sql(String statement, Object... parameters) {
        TransactionUtil.handle(() -> {
            Query query = ThreadLocalContext.get().getEntityManager().createNativeQuery(statement);
            for (int i = 0; i < parameters.length; i++) {
                query.setParameter(i + 1, parameters[i]);
            }
            query.executeUpdate();
        });
    }

    @SuppressWarnings("unchecked")
    private static List<Object> rows(String select, String documentId) {
        List<Object> rows = new ArrayList<>();
        TransactionUtil.handle(() -> rows.addAll(ThreadLocalContext.get().getEntityManager()
                .createNativeQuery(select).setParameter(1, documentId).getResultList()));
        return rows;
    }

    private static Map<String, Object> documentRow(String documentId) {
        Object[] row = (Object[]) rows("select " + String.join(", ", DOCUMENT_COLUMNS)
                + " from T_DOCUMENT where DOC_ID_C = ?1", documentId).get(0);
        Map<String, Object> columns = new TreeMap<>();
        for (int i = 0; i < row.length; i++) {
            columns.put(DOCUMENT_COLUMNS.get(i), row[i]);
        }
        return columns;
    }

    /** Definition id to raw value. An absent key is "no row", a null value is "row without a value". */
    private static Map<String, String> metadataRows(String documentId) {
        Map<String, String> values = new HashMap<>();
        for (Object row : rows("select DME_IDMETADATA_C, DME_VALUE_C from T_DOCUMENT_METADATA"
                + " where DME_IDDOCUMENT_C = ?1", documentId)) {
            String metadataId = (String) ((Object[]) row)[0];
            Assertions.assertFalse(values.containsKey(metadataId), "two rows for definition " + metadataId);
            values.put(metadataId, (String) ((Object[]) row)[1]);
        }
        return values;
    }

    /** Link row ids, deleted ones included: a link dropped and added again shows up as a change. */
    private static List<String> linkRows(String documentId) {
        List<String> links = new ArrayList<>();
        for (String select : List.of(
                "select DOT_ID_C, DOT_IDTAG_C, DOT_DELETEDATE_D from T_DOCUMENT_TAG where DOT_IDDOCUMENT_C = ?1 order by DOT_ID_C",
                "select REL_ID_C, REL_IDDOCTO_C, REL_DELETEDATE_D from T_RELATION where REL_IDDOCFROM_C = ?1 order by REL_ID_C")) {
            for (Object row : rows(select, documentId)) {
                links.add(Arrays.toString((Object[]) row));
            }
        }
        return links;
    }

    private record Stored(Map<String, Object> document, Map<String, String> metadata, List<String> links) {
    }

    private static Stored stored(String documentId) {
        return new Stored(documentRow(documentId), metadataRows(documentId), linkRows(documentId));
    }

    private static long activeLinks(String documentId, String table) {
        String select = table.equals("T_RELATION")
                ? "select REL_IDDOCTO_C from T_RELATION where REL_IDDOCFROM_C = ?1 and REL_DELETEDATE_D is null"
                : "select DOT_IDTAG_C from T_DOCUMENT_TAG where DOT_IDDOCUMENT_C = ?1 and DOT_DELETEDATE_D is null";
        return rows(select, documentId).size();
    }

    // ---- requests --------------------------------------------------------------------------------

    private Form partial(String... parameters) {
        return form("partial", "true").apply(parameters);
    }

    private static PairAppender form(String... parameters) {
        Form form = new Form();
        PairAppender appender = more -> {
            for (int i = 0; i < more.length; i += 2) {
                form.param(more[i], more[i + 1]);
            }
            return form;
        };
        appender.apply(parameters);
        return appender;
    }

    private interface PairAppender {
        Form apply(String... parameters);
    }

    private Response post(String documentId, String token, Form form) {
        Invocation.Builder builder = target().path("/document/" + documentId).request();
        if (token != null) {
            builder = builder.cookie(COOKIE, token);
        }
        return builder.post(Entity.form(form));
    }

    private void save(String documentId, String token, Form form) {
        try (Response response = post(documentId, token, form)) {
            Assertions.assertEquals(200, response.getStatus(), () -> response.readEntity(String.class));
        }
    }

    private void assertRefused(int status, String documentId, String token, Form form) {
        Stored before = stored(documentId);
        try (Response response = post(documentId, token, form)) {
            Assertions.assertEquals(status, response.getStatus(), () -> form.asMap() + " answered "
                    + response.readEntity(String.class));
            if (status == 400) {
                Assertions.assertEquals("ValidationError",
                        response.readEntity(JsonObject.class).getString("type"), form.asMap().toString());
            }
        }
        Assertions.assertEquals(before, stored(documentId), "a refused save must not write: " + form.asMap());
    }

    private String put(String path, String token, Form form) {
        return target().path(path).request().cookie(COOKIE, token)
                .put(Entity.form(form), JsonObject.class).getString("id");
    }

    private String metadata(String name, String type, String vocabulary) {
        Form form = new Form().param("name", name).param("type", type);
        if (vocabulary != null) {
            form.param("vocabulary", vocabulary);
        }
        String id = put("/metadata", adminToken(), form);
        metadataIds.add(id);
        return id;
    }

    private String tag(String token, String name) {
        return put("/tag", token, new Form().param("name", name).param("color", "#ff0000"));
    }

    private String document(String token, String title) {
        return put("/document", token, new Form().param("title", title).param("language", "eng")
                .param("create_date", "1500000000000"));
    }

    private String user(String name) {
        clientUtil.createUser(name);
        return clientUtil.login(name);
    }

    private void grant(String documentId, String ownerToken, String username, String... permissions) {
        for (String permission : permissions) {
            target().path("/acl").request().cookie(COOKIE, ownerToken)
                    .put(Entity.form(new Form().param("source", documentId).param("perm", permission)
                            .param("target", username).param("type", "USER")), JsonObject.class);
        }
    }

    /** A document with every submittable field filled, one tag and one relation. */
    private String filledDocument(String token, String name) {
        String related = document(token, name + " related");
        String id = document(token, name);
        save(id, token, form("title", name, "language", "eng", "description", "seed", "subject", "subject",
                "identifier", "identifier", "publisher", "publisher", "format", "format", "source", "source",
                "type", "type", "coverage", "coverage", "rights", "rights",
                "tags", tag(token, name.replace(" ", "")), "relations", related).apply());
        return id;
    }

    // ---- kept ------------------------------------------------------------------------------------

    @Test
    public void testUnrelatedSaveKeepsEveryRawValue() {
        String token = user("partial_raw");
        String vocabulary = "partial-raw";
        String entryId = target().path("/vocabulary").request().cookie(COOKIE, adminToken())
                .put(Entity.form(new Form().param("name", vocabulary).param("value", "gone").param("order", "0")),
                        JsonObject.class).getString("id");

        String text = metadata("partialText", "STRING", null);
        String integer = metadata("partialInteger", "INTEGER", null);
        String decimal = metadata("partialFloat", "FLOAT", null);
        String flag = metadata("partialBoolean", "BOOLEAN", null);
        String date = metadata("partialDate", "DATE", null);
        String stale = metadata("partialVocabulary", "VOCABULARY", vocabulary);
        String emptied = metadata("partialEmptied", "STRING", null);
        String unset = metadata("partialUnset", "STRING", null);
        String edited = metadata("partialEdited", "STRING", null);

        String id = filledDocument(token, "Partial raw");
        save(id, token, form("title", "Partial raw", "language", "eng",
                "metadata_id", text, "metadata_value", "",
                "metadata_id", integer, "metadata_value", "0",
                "metadata_id", decimal, "metadata_value", "1.50",
                "metadata_id", flag, "metadata_value", "false",
                "metadata_id", date, "metadata_value", "0",
                "metadata_id", stale, "metadata_value", "gone",
                "metadata_id", emptied, "metadata_value", "x").apply());
        target().path("/vocabulary/" + entryId).request().cookie(COOKIE, adminToken()).delete(JsonObject.class);
        sql("update T_DOCUMENT_METADATA set DME_VALUE_C = null where DME_IDDOCUMENT_C = ?1 and DME_IDMETADATA_C = ?2",
                id, emptied);
        sql("update T_DOCUMENT set DOC_DESCRIPTION_C = ?1, DOC_SUBJECT_C = '', DOC_IDENTIFIER_C = null"
                + " where DOC_ID_C = ?2", RAW_DESCRIPTION, id);

        Stored before = stored(id);
        Map<String, String> expectedMetadata = new HashMap<>();
        expectedMetadata.put(text, "");
        expectedMetadata.put(integer, "0");
        expectedMetadata.put(decimal, "1.50");
        expectedMetadata.put(flag, "false");
        expectedMetadata.put(date, "0");
        expectedMetadata.put(stale, "gone");
        expectedMetadata.put(emptied, null);
        Assertions.assertEquals(expectedMetadata, before.metadata(), "seed");
        Assertions.assertEquals("", before.document().get("DOC_SUBJECT_C"), "seed");

        save(id, token, partial("publisher", "changed", "metadata_id", edited, "metadata_value", "new"));

        Map<String, Object> expectedDocument = new TreeMap<>(before.document());
        expectedDocument.put("DOC_PUBLISHER_C", "changed");
        expectedMetadata.put(edited, "new");
        Assertions.assertEquals(new Stored(expectedDocument, expectedMetadata, before.links()), stored(id));
        Assertions.assertFalse(stored(id).metadata().containsKey(unset), "an unset field gets no row");
    }

    @Test
    public void testEachFieldIsSavedAlone() {
        String token = user("partial_alone");
        String id = filledDocument(token, "Partial alone");
        Map<String, String> columns = new TreeMap<>(Map.of("title", "DOC_TITLE_C", "description", "DOC_DESCRIPTION_C",
                "subject", "DOC_SUBJECT_C", "identifier", "DOC_IDENTIFIER_C", "publisher", "DOC_PUBLISHER_C",
                "format", "DOC_FORMAT_C", "source", "DOC_SOURCE_C", "type", "DOC_TYPE_C",
                "coverage", "DOC_COVERAGE_C", "rights", "DOC_RIGHTS_C"));
        columns.put("language", "DOC_LANGUAGE_C");
        for (Map.Entry<String, String> column : columns.entrySet()) {
            String value = column.getKey().equals("language") ? "fra" : "only " + column.getKey();
            Stored before = stored(id);
            save(id, token, partial(column.getKey(), value));
            before.document().put(column.getValue(), value);
            Assertions.assertEquals(before, stored(id), column.getKey());
        }

        // An empty value is a submitted value: stored as such, not turned into "unset".
        save(id, token, partial("subject", ""));
        Assertions.assertEquals("", documentRow(id).get("DOC_SUBJECT_C"));

        Stored before = stored(id);
        save(id, token, partial("create_date", "1400000000000"));
        before.document().put("DOC_CREATEDATE_D", new Timestamp(1400000000000L));
        Assertions.assertEquals(before, stored(id));

        // Nothing but the switch: accepted, changes nothing.
        save(id, token, partial());
        Assertions.assertEquals(before, stored(id));
    }

    @Test
    public void testTwoPeopleSavingInTurnKeepBoth() throws Exception {
        String ownerToken = user("partial_turn_a");
        String otherToken = user("partial_turn_b");
        String first = metadata("partialTurnFirst", "STRING", null);
        String second = metadata("partialTurnSecond", "INTEGER", null);
        String id = filledDocument(ownerToken, "Partial turn");
        grant(id, ownerToken, "partial_turn_b", "READ", "WRITE");

        save(id, ownerToken, partial("subject", "from A", "metadata_id", first, "metadata_value", "from A"));
        save(id, otherToken, partial("publisher", "from B", "metadata_id", second, "metadata_value", "0"));
        save(id, ownerToken, partial("metadata_id", first, "metadata_value", "again A"));

        Map<String, Object> document = documentRow(id);
        Assertions.assertEquals("from A", document.get("DOC_SUBJECT_C"));
        Assertions.assertEquals("from B", document.get("DOC_PUBLISHER_C"));
        Assertions.assertEquals("Partial turn", document.get("DOC_TITLE_C"));
        Assertions.assertEquals(Map.of(first, "again A", second, "0"), metadataRows(id));
        // The second person cannot see the owner's tag: it stays.
        Assertions.assertEquals(1, activeLinks(id, "T_DOCUMENT_TAG"));

        // The side effects of a save are those of a full one: the saver becomes a contributor.
        awaitAsyncQuiescence("the saves publish document-updated events");
        JsonArray contributors = target().path("/document/" + id).request().cookie(COOKIE, ownerToken)
                .get(JsonObject.class).getJsonArray("contributors");
        Assertions.assertTrue(contributors.getValuesAs(JsonObject.class).stream()
                .anyMatch(contributor -> contributor.getString("username").equals("partial_turn_b")));
    }

    /**
     * A save that overlaps another one must not write back the values it read before the other
     * finished. The test holds the other save open, so the request cannot get past it.
     */
    @Test
    public void testOverlappingSaveKeepsTheOtherField() throws Exception {
        String token = user("partial_overlap");
        String id = filledDocument(token, "Partial overlap");
        awaitAsyncQuiescence("the seed publishes document-updated events");

        CompletableFuture<?>[] request = new CompletableFuture<?>[1];
        TransactionUtil.handle(() -> {
            EntityManager em = ThreadLocalContext.get().getEntityManager();
            em.createNativeQuery("update T_DOCUMENT set DOC_SUBJECT_C = 'other' where DOC_ID_C = ?1")
                    .setParameter(1, id).executeUpdate();
            request[0] = CompletableFuture.runAsync(() -> save(id, token, partial("publisher", "mine")));
            // The write above is uncommitted until this lambda returns. The request must be parked on
            // the row by then, or it would simply run after the commit and prove nothing.
            awaitBlockedSession(em);
            Assertions.assertFalse(request[0].isDone());
        });
        request[0].get(30, TimeUnit.SECONDS);

        Assertions.assertEquals("other", documentRow(id).get("DOC_SUBJECT_C"));
        Assertions.assertEquals("mine", documentRow(id).get("DOC_PUBLISHER_C"));
    }

    private static void awaitBlockedSession(EntityManager em) {
        boolean h2 = em.createNativeQuery("select count(*) from information_schema.tables"
                + " where table_schema = 'INFORMATION_SCHEMA' and table_name = 'SESSIONS'")
                .getSingleResult().toString().equals("1");
        String blocked = h2
                ? "select count(*) from information_schema.sessions where blocker_id is not null"
                : "select count(*) from pg_stat_activity where pg_backend_pid() = any(pg_blocking_pids(pid))";
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (((Number) em.createNativeQuery(blocked).getSingleResult()).longValue() == 0) {
            Assertions.assertTrue(System.nanoTime() < deadline, "the request never reached the locked row");
            try {
                Thread.sleep(25);
            } catch (InterruptedException e) {
                throw new IllegalStateException(e);
            }
        }
    }

    // ---- cleared ---------------------------------------------------------------------------------

    @Test
    public void testOnlyNamedFieldsAreCleared() {
        String token = user("partial_clear");
        String vocabulary = "partial-clear";
        String entryId = target().path("/vocabulary").request().cookie(COOKIE, adminToken())
                .put(Entity.form(new Form().param("name", vocabulary).param("value", "gone").param("order", "0")),
                        JsonObject.class).getString("id");
        String stale = metadata("partialClearStale", "VOCABULARY", vocabulary);
        String kept = metadata("partialClearKept", "STRING", null);
        String unset = metadata("partialClearUnset", "STRING", null);
        String id = filledDocument(token, "Partial clear");
        save(id, token, partial("metadata_id", stale, "metadata_value", "gone",
                "metadata_id", kept, "metadata_value", ""));
        target().path("/vocabulary/" + entryId).request().cookie(COOKIE, adminToken()).delete(JsonObject.class);

        Map<String, String> columns = new TreeMap<>(Map.of("description", "DOC_DESCRIPTION_C",
                "subject", "DOC_SUBJECT_C", "identifier", "DOC_IDENTIFIER_C", "publisher", "DOC_PUBLISHER_C",
                "format", "DOC_FORMAT_C", "source", "DOC_SOURCE_C", "type", "DOC_TYPE_C",
                "coverage", "DOC_COVERAGE_C", "rights", "DOC_RIGHTS_C"));
        for (Map.Entry<String, String> column : columns.entrySet()) {
            Stored before = stored(id);
            save(id, token, partial("clear", column.getKey()));
            Assertions.assertNotNull(before.document().put(column.getValue(), null), column.getKey());
            Assertions.assertEquals(before, stored(id), column.getKey());
        }

        save(id, token, partial("clear", "metadata:" + stale, "clear", "metadata:" + unset));
        Map<String, String> expected = new HashMap<>();
        expected.put(stale, null);
        expected.put(kept, "");
        Assertions.assertEquals(expected, metadataRows(id));

        Assertions.assertEquals(1, activeLinks(id, "T_DOCUMENT_TAG"));
        save(id, token, partial("clear", "tags", "tags_reset", "true"));
        Assertions.assertEquals(0, activeLinks(id, "T_DOCUMENT_TAG"));
        Assertions.assertEquals(1, activeLinks(id, "T_RELATION"));
        save(id, token, partial("clear", "relations", "subject", "with a value"));
        Assertions.assertEquals(0, activeLinks(id, "T_RELATION"));
        Assertions.assertEquals("with a value", documentRow(id).get("DOC_SUBJECT_C"));
    }

    @Test
    public void testClearingTagsKeepsThoseTheCallerCannotSee() {
        String ownerToken = user("partial_tags_a");
        String otherToken = user("partial_tags_b");
        String id = filledDocument(ownerToken, "Partial tags");
        grant(id, ownerToken, "partial_tags_b", "READ", "WRITE");
        save(id, otherToken, partial("tags", tag(otherToken, "partialOwnTag")));
        Assertions.assertEquals(2, activeLinks(id, "T_DOCUMENT_TAG"));
        save(id, otherToken, partial("clear", "tags"));
        Assertions.assertEquals(1, activeLinks(id, "T_DOCUMENT_TAG"));
    }

    // ---- refused ---------------------------------------------------------------------------------

    @Test
    public void testInvalidPartialSavesAreRefusedAndWriteNothing() {
        String token = user("partial_refused");
        String text = metadata("partialRefusedText", "STRING", null);
        String integer = metadata("partialRefusedInteger", "INTEGER", null);
        String id = filledDocument(token, "Partial refused");
        save(id, token, partial("metadata_id", text, "metadata_value", "kept"));

        for (String name : List.of("nonsense", "", "Subject", "title", "language", "create_date", "metadata",
                "metadata:", "metadata:unknown", "metadata_id", "partial")) {
            assertRefused(400, id, token, partial("subject", "no", "clear", name));
        }
        assertRefused(400, id, token, partial("subject", "no", "clear", "subject"));
        assertRefused(400, id, token, partial("clear", "metadata:" + text,
                "metadata_id", text, "metadata_value", "no"));
        assertRefused(400, id, token, partial("title", " "));
        assertRefused(400, id, token, partial("language", "xxx"));
        assertRefused(400, id, token, partial("language", ""));
        assertRefused(400, id, token, partial("subject", "no", "metadata_id", text));
        assertRefused(400, id, token, partial("subject", "no", "metadata_value", "no"));
        assertRefused(400, id, token, partial("metadata_id", "unknown", "metadata_value", "no"));
        assertRefused(400, id, token, partial("metadata_id", text, "metadata_value", "no",
                "metadata_id", integer, "metadata_value", ""));
        // It would clear the values the form never showed, without naming them.
        assertRefused(400, id, token, partial("metadata_reset", "true"));
    }

    @Test
    public void testUnclearSwitchIsRefusedInsteadOfReplacingEverything() {
        String token = user("partial_switch");
        String text = metadata("partialSwitchText", "STRING", null);
        String integer = metadata("partialSwitchInteger", "INTEGER", null);
        String id = filledDocument(token, "Partial switch");
        save(id, token, partial("metadata_id", text, "metadata_value", "kept"));
        for (String value : List.of("", "1", "yes")) {
            assertRefused(400, id, token, form("partial", value, "title", "Partial switch", "language", "eng",
                    "metadata_id", integer, "metadata_value", "1").apply());
        }
        // Sent twice with opposite values, whichever comes first.
        for (String first : List.of("true", "false")) {
            assertRefused(400, id, token, form("partial", first, "partial", first.equals("true") ? "false" : "true",
                    "title", "no", "language", "eng", "metadata_id", integer, "metadata_value", "1").apply());
        }
        // The same parameter sent bare, without an equals sign.
        Stored before = stored(id);
        try (Response response = target().path("/document/" + id).request().cookie(COOKIE, token)
                .post(Entity.entity("partial&title=no&language=eng&metadata_id=" + integer + "&metadata_value=1",
                        MediaType.APPLICATION_FORM_URLENCODED_TYPE))) {
            Assertions.assertEquals(400, response.getStatus());
        }
        Assertions.assertEquals(before, stored(id));
    }

    @Test
    public void testPermissionIsCheckedAsForAFullSave() {
        String ownerToken = user("partial_perm_a");
        String readerToken = user("partial_perm_b");
        String strangerToken = user("partial_perm_c");
        String id = filledDocument(ownerToken, "Partial permission");
        grant(id, ownerToken, "partial_perm_b", "READ");

        for (String token : Arrays.asList(readerToken, strangerToken, null)) {
            assertRefused(403, id, token, partial("subject", "no"));
            assertRefused(403, id, token, partial("clear", "subject"));
            // Whether a definition exists is not told to somebody who may not write.
            assertRefused(403, id, token, partial("clear", "metadata:unknown"));
            assertRefused(403, id, token, partial());
        }
        try (Response response = post("00000000-0000-0000-0000-000000000000", adminToken(), partial("subject", "no"))) {
            Assertions.assertEquals(404, response.getStatus());
        }
    }

    // ---- without the parameter -------------------------------------------------------------------

    @Test
    public void testWithoutTheParameterNothingChanges() {
        String token = user("partial_absent");
        String first = metadata("partialAbsentFirst", "STRING", null);
        String second = metadata("partialAbsentSecond", "STRING", null);
        String id = filledDocument(token, "Partial absent");
        Form both = form("title", "Partial absent", "language", "eng", "metadata_id", first, "metadata_value", "1",
                "metadata_id", second, "metadata_value", "2").apply();

        assertRefused(400, id, token, form("subject", "no").apply());
        assertRefused(400, id, token, form("partial", "false", "subject", "no").apply());

        for (String[] prefix : new String[][]{{}, {"partial", "false"}}) {
            save(id, token, both);
            save(id, token, form(prefix).apply("title", "Partial absent", "language", "eng",
                    "metadata_id", second, "metadata_value", "3", "clear", "subject", "clear", "nonsense"));
            Map<String, String> replaced = new HashMap<>();
            replaced.put(first, null);
            replaced.put(second, "3");
            Assertions.assertEquals(replaced, metadataRows(id));
            Assertions.assertEquals("subject", documentRow(id).get("DOC_SUBJECT_C"));

            save(id, token, form(prefix).apply("title", "Partial absent", "language", "eng", "metadata_reset", "true"));
            replaced.put(second, null);
            Assertions.assertEquals(replaced, metadataRows(id));
        }
    }
}
