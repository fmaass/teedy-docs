package com.sismics.docs.rest;

import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import com.sismics.util.jpa.EMF;
import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityTransaction;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.Invocation;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.glassfish.jersey.media.multipart.FormDataMultiPart;
import org.glassfish.jersey.media.multipart.MultiPartFeature;
import org.glassfish.jersey.media.multipart.file.StreamDataBodyPart;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;

/**
 * Tests the document type resource.
 *
 * <p>Types are shared by the whole instance and outlive each test of this class, so every assertion is
 * scoped to the types the test created.</p>
 */
public class TestDocumentTypeResource extends BaseJerseyTest {
    private static final String STAR = "emoji:⭐";

    private Invocation.Builder request(String path, String token) {
        Invocation.Builder builder = target().path(path).request();
        return token == null ? builder : builder.cookie(TokenBasedSecurityFilter.COOKIE_NAME, token);
    }

    private Response put(String token, Form form) {
        return request("/documenttype", token).put(Entity.form(form));
    }

    private Response post(String token, String id, Form form) {
        return request("/documenttype/" + id, token).post(Entity.form(form));
    }

    private Response delete(String token, String id) {
        return request("/documenttype/" + id, token).delete();
    }

    private JsonObject ok(Response response) {
        JsonObject body = response.readEntity(JsonObject.class);
        Assertions.assertEquals(200, response.getStatus(), () -> "unexpected refusal: " + body);
        return body;
    }

    private String create(String token, Form form) {
        return ok(put(token, form)).getString("id");
    }

    private String createMetadata(String token, String name) {
        return ok(request("/metadata", token).put(Entity.form(new Form()
                .param("name", name).param("type", "STRING")))).getString("id");
    }

    private String createDocument(String token, String title) {
        return ok(request("/document", token).put(Entity.form(new Form()
                .param("title", title).param("language", "eng")))).getString("id");
    }

    private JsonArray list(String token) {
        return ok(request("/documenttype", token).get()).getJsonArray("document_types");
    }

    /** The type as the list returns it, or null when it is not listed. */
    private JsonObject read(String token, String id) {
        for (JsonValue value : list(token)) {
            if (id.equals(value.asJsonObject().getString("id"))) {
                return value.asJsonObject();
            }
        }
        return null;
    }

    /** The type's definitions in order, each marked with an asterisk when required. */
    private List<String> fields(JsonObject type) {
        List<String> fields = new ArrayList<>();
        for (JsonValue value : type.getJsonArray("metadata")) {
            JsonObject field = value.asJsonObject();
            fields.add(field.getString("id") + (field.getBoolean("required") ? "*" : ""));
        }
        return fields;
    }

    /**
     * Sends the same request as nobody, as an ordinary user and as an administrator. Only the
     * administrator may learn WHY it is refused; the other two get the plain 403.
     */
    private JsonObject assertRefused(Function<String, Response> request, String userToken, String adminToken,
                                     int adminStatus, String adminType) {
        for (String token : new String[] { null, userToken }) {
            Response response = request.apply(token);
            Assertions.assertEquals(403, response.getStatus());
            Assertions.assertEquals("ForbiddenError", response.readEntity(JsonObject.class).getString("type"));
        }
        Response response = request.apply(adminToken);
        Assertions.assertEquals(adminStatus, response.getStatus());
        if (adminType == null) {
            return null;
        }
        JsonObject body = response.readEntity(JsonObject.class);
        Assertions.assertEquals(adminType, body.getString("type"));
        return body;
    }

    private void executeSql(String sql, Object... parameters) {
        inTransaction(em -> {
            jakarta.persistence.Query q = em.createNativeQuery(sql);
            for (int i = 0; i < parameters.length; i++) {
                q.setParameter(i + 1, parameters[i]);
            }
            return q.executeUpdate();
        });
    }

    private long count(String sql, Object parameter) {
        return inTransaction(em -> ((Number) em.createNativeQuery(sql).setParameter(1, parameter)
                .getSingleResult()).longValue());
    }

    private <T> T inTransaction(Function<EntityManager, T> work) {
        EntityManager previous = ThreadLocalContext.get().getEntityManager();
        EntityManager em = EMF.get().createEntityManager();
        EntityTransaction tx = em.getTransaction();
        try {
            ThreadLocalContext.get().setEntityManager(em);
            tx.begin();
            T result = work.apply(em);
            tx.commit();
            return result;
        } finally {
            if (tx.isActive()) {
                tx.rollback();
            }
            em.close();
            ThreadLocalContext.get().setEntityManager(previous);
        }
    }

    /** An administrator defines a type, everybody signed in reads it, and an anonymous caller does not. */
    @Test
    public void testAnAdministratorDefinesATypeAndUsersReadIt() {
        String admin = adminToken();
        clientUtil.createUser("doctype_reader");
        String user = clientUtil.login("doctype_reader");
        String amount = createMetadata(admin, "Type amount");
        String due = createMetadata(admin, "Type due");

        String invoice = create(admin, new Form().param("name", " Invoice ").param("icon", STAR).param("order", "7")
                .param("metadata_id", due).param("metadata_id", amount).param("required_metadata_id", amount));
        String receipt = create(admin, new Form().param("name", "Receipt").param("order", "3"));
        String appended = create(admin, new Form().param("name", "Appended"));

        JsonObject read = read(user, invoice);
        Assertions.assertEquals("Invoice", read.getString("name"), "the name is trimmed");
        Assertions.assertEquals(STAR, read.getString("icon"));
        Assertions.assertEquals(7, read.getInt("order"));
        Assertions.assertEquals(List.of(due, amount + "*"), fields(read),
                "the definitions keep the order they were sent in, and only the named one is required");

        JsonObject plain = read(user, receipt);
        Assertions.assertFalse(plain.containsKey("icon"), "a type without an icon has no icon key");
        Assertions.assertEquals(List.of(), fields(plain));

        List<String> listed = ids(list(user));
        Assertions.assertTrue(listed.indexOf(receipt) < listed.indexOf(invoice), "types are listed by their order");
        Assertions.assertEquals(appended, listed.get(listed.size() - 1), "a type created without an order goes last");

        Assertions.assertEquals(403, request("/documenttype", null).get().getStatus());
    }

    /** On an update an omitted parameter changes nothing, and an empty one clears. */
    @Test
    public void testAnUpdateChangesOnlyWhatWasSent() {
        String admin = adminToken();
        String first = createMetadata(admin, "Update first");
        String second = createMetadata(admin, "Update second");
        String id = create(admin, new Form().param("name", "Contract").param("icon", STAR).param("order", "4")
                .param("metadata_id", first).param("required_metadata_id", first));

        ok(post(admin, id, new Form().param("name", "Agreement")));
        JsonObject read = read(admin, id);
        Assertions.assertEquals("Agreement", read.getString("name"));
        Assertions.assertEquals(STAR, read.getString("icon"));
        Assertions.assertEquals(4, read.getInt("order"));
        Assertions.assertEquals(List.of(first + "*"), fields(read));

        ok(post(admin, id, new Form().param("name", "Agreement").param("order", "0")
                .param("metadata_id", second).param("metadata_id", first).param("required_metadata_id", second)));
        read = read(admin, id);
        Assertions.assertEquals(0, read.getInt("order"));
        Assertions.assertEquals(List.of(second + "*", first), fields(read), "the whole list is replaced, in order");

        ok(post(admin, id, new Form().param("name", "Agreement").param("icon", "").param("metadata_id", "")));
        read = read(admin, id);
        Assertions.assertFalse(read.containsKey("icon"));
        Assertions.assertEquals(List.of(), fields(read));
    }

    /** A type created without an order goes last even when no larger number is left. */
    @Test
    public void testATypeWithoutAnOrderGoesLastAtTheLargestNumber() {
        String admin = adminToken();
        String largest = String.valueOf(Integer.MAX_VALUE);
        String first = create(admin, new Form().param("name", "Largest created").param("order", largest));
        assertNextGoesLast(admin, "After created");

        // The same when an update sets the number
        ok(post(admin, first, new Form().param("name", "Largest updated").param("order", largest)));
        assertNextGoesLast(admin, "After updated");
        assertNextGoesLast(admin, "And one more");
    }

    private void assertNextGoesLast(String admin, String name) {
        List<String> before = ids(list(admin));
        String id = create(admin, new Form().param("name", name));
        JsonArray after = list(admin);
        List<String> expected = new ArrayList<>(before);
        expected.add(id);
        Assertions.assertEquals(expected, ids(after), "the new type goes last and the others keep their sequence");
        int previous = -1;
        for (JsonValue value : after) {
            int order = value.asJsonObject().getInt("order");
            Assertions.assertTrue(order >= Math.max(previous, 0), "no position is negative or out of sequence");
            previous = order;
        }
        Assertions.assertTrue(previous > after.getJsonObject(after.size() - 2).getInt("order"),
                "the new type has a position of its own");
    }

    private List<String> ids(JsonArray types) {
        return types.stream().map(value -> value.asJsonObject().getString("id")).toList();
    }

    /** A name belongs to one type, whatever its case or surrounding spaces; a type may keep its own. */
    @Test
    public void testNamesAreUniqueIgnoringCase() {
        String admin = adminToken();
        clientUtil.createUser("doctype_unique");
        String user = clientUtil.login("doctype_unique");
        String taken = create(admin, new Form().param("name", "Delivery Note"));
        String other = create(admin, new Form().param("name", "Packing list"));
        int listedBefore = list(admin).size();

        for (String name : new String[] { "Delivery Note", "delivery NOTE", "  Delivery note " }) {
            Form form = new Form().param("name", name);
            assertRefused(token -> put(token, form), user, admin, 400, "AlreadyExistingDocumentType");
            assertRefused(token -> post(token, other, form), user, admin, 400, "AlreadyExistingDocumentType");
        }
        Assertions.assertEquals(listedBefore, list(admin).size());
        Assertions.assertEquals("Packing list", read(admin, other).getString("name"));

        ok(post(admin, taken, new Form().param("name", "Delivery Note")));
        ok(post(admin, taken, new Form().param("name", "DELIVERY NOTE")));
        Assertions.assertEquals("DELIVERY NOTE", read(admin, taken).getString("name"));

        // A deleted type gives its name back
        ok(delete(admin, taken));
        ok(post(admin, other, new Form().param("name", "Delivery note")));
    }

    /** Every invalid definition is refused, on create and on update, and leaves nothing behind. */
    @Test
    public void testInvalidDefinitionsAreRefused() {
        String admin = adminToken();
        clientUtil.createUser("doctype_invalid");
        String user = clientUtil.login("doctype_invalid");
        String known = createMetadata(admin, "Known");
        String deleted = createMetadata(admin, "Deleted");
        ok(request("/metadata/" + deleted, admin).delete());
        String id = create(admin, new Form().param("name", "Stable").param("metadata_id", known));
        JsonObject before = read(admin, id);
        int listedBefore = list(admin).size();

        List<Form> invalid = List.of(
                new Form(),
                new Form().param("name", "   "),
                new Form().param("name", "x".repeat(51)),
                new Form().param("name", "Bad").param("icon", "fa-star"),
                new Form().param("name", "Bad").param("order", "first"),
                new Form().param("name", "Bad").param("order", "-1"),
                new Form().param("name", "Bad").param("metadata_id", "unknown"),
                new Form().param("name", "Bad").param("metadata_id", deleted),
                new Form().param("name", "Bad").param("metadata_id", known).param("metadata_id", known),
                new Form().param("name", "Bad").param("metadata_id", known).param("required_metadata_id", deleted),
                new Form().param("name", "Bad").param("required_metadata_id", known));
        for (Form form : invalid) {
            assertRefused(token -> put(token, form), user, admin, 400, "ValidationError");
            assertRefused(token -> post(token, id, form), user, admin, 400, "ValidationError");
        }
        Form unknownIcon = new Form().param("name", "Bad").param("icon", "set:unknown");
        assertRefused(token -> put(token, unknownIcon), user, admin, 400, "IconNotFound");
        assertRefused(token -> post(token, id, unknownIcon), user, admin, 400, "IconNotFound");

        Assertions.assertEquals(before, read(admin, id));
        Assertions.assertEquals(listedBefore, list(admin).size());

        // The longest name is still accepted.
        ok(post(admin, id, new Form().param("name", "x".repeat(50))));
    }

    /** A valid change is refused to everybody but an administrator, and an unknown type is 404 to him. */
    @Test
    public void testOnlyAnAdministratorMayChangeTypes() {
        String admin = adminToken();
        clientUtil.createUser("doctype_nochange");
        String user = clientUtil.login("doctype_nochange");
        String id = create(admin, new Form().param("name", "Protected"));
        JsonObject before = read(admin, id);
        int listedBefore = list(admin).size();

        Form valid = new Form().param("name", "Changed");
        for (String token : new String[] { null, user }) {
            Assertions.assertEquals(403, put(token, valid).getStatus());
            Assertions.assertEquals(403, post(token, id, valid).getStatus());
            Assertions.assertEquals(403, delete(token, id).getStatus());
        }
        Assertions.assertEquals(before, read(user, id));
        Assertions.assertEquals(listedBefore, list(user).size());

        assertRefused(token -> post(token, "unknown", valid), user, admin, 404, null);
        assertRefused(token -> delete(token, "unknown"), user, admin, 404, null);

        ok(delete(admin, id));
        Assertions.assertNull(read(admin, id));
        Assertions.assertEquals(404, delete(admin, id).getStatus(), "a deleted type is gone");
    }

    /** A type in use cannot be deleted, and the refusal counts trashed documents too. */
    @Test
    public void testATypeInUseIsNotDeleted() {
        String admin = adminToken();
        clientUtil.createUser("doctype_inuse");
        String user = clientUtil.login("doctype_inuse");
        String field = createMetadata(admin, "In use field");
        String id = create(admin, new Form().param("name", "In use").param("metadata_id", field));

        // The count covers documents the administrator cannot see: these belong to somebody else.
        String live = createDocument(user, "Live");
        String trashed = createDocument(user, "Trashed");
        executeSql("update T_DOCUMENT set DOC_IDTYPE_C = ?1 where DOC_ID_C in (?2, ?3)", id, live, trashed);
        ok(request("/document/" + trashed, user).delete());
        Assertions.assertEquals(1, count(
                "select count(*) from T_DOCUMENT where DOC_ID_C = ?1 and DOC_DELETEDATE_D is not null", trashed));

        JsonObject refusal = assertRefused(token -> delete(token, id), user, admin, 400, "DocumentTypeInUse");
        Assertions.assertEquals(2, refusal.getInt("count"));
        Assertions.assertTrue(refusal.getString("message").contains("2"), "the message carries the count too");

        // Only the trashed document left: still refused.
        executeSql("update T_DOCUMENT set DOC_IDTYPE_C = null where DOC_ID_C = ?1", live);
        refusal = assertRefused(token -> delete(token, id), user, admin, 400, "DocumentTypeInUse");
        Assertions.assertEquals(1, refusal.getInt("count"));
        Assertions.assertEquals(List.of(field), fields(read(admin, id)), "a refused deletion keeps the links");

        // Once the trashed document is gone for good, nothing holds the type any more.
        ok(request("/document/" + trashed + "/permanent", user).delete());
        ok(delete(admin, id));
        Assertions.assertNull(read(admin, id));
        Assertions.assertEquals(0, count(
                "select count(*) from T_DOCUMENT_TYPE_METADATA where DTM_IDTYPE_C = ?1", id));
    }

    /** Deleting a metadata definition takes it off every type, so no type requires an invisible field. */
    @Test
    public void testDeletingADefinitionRemovesItFromTypes() {
        String admin = adminToken();
        String doomed = createMetadata(admin, "Doomed");
        String kept = createMetadata(admin, "Kept");
        String id = create(admin, new Form().param("name", "Two fields")
                .param("metadata_id", doomed).param("metadata_id", kept).param("required_metadata_id", doomed));

        ok(request("/metadata/" + doomed, admin).delete());

        Assertions.assertEquals(List.of(kept), fields(read(admin, id)));
        Assertions.assertEquals(0, count(
                "select count(*) from T_DOCUMENT_TYPE_METADATA where DTM_IDMETADATA_C = ?1", doomed));
    }

    /** Deleting an uploaded icon clears it from the types using it, as it does from tags. */
    @Test
    public void testDeletingAnUploadedIconClearsItFromTypes() throws Exception {
        String admin = adminToken();
        byte[] svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"><path d=\"M2 2h12\"/></svg>"
                .getBytes(StandardCharsets.UTF_8);
        String iconId;
        try (FormDataMultiPart multiPart = new FormDataMultiPart()) {
            multiPart.field("name", "Type icon")
                    .bodyPart(new StreamDataBodyPart("image", new ByteArrayInputStream(svg), "type.svg"));
            iconId = ok(target().register(MultiPartFeature.class).path("/tag/icon").request()
                    .cookie(TokenBasedSecurityFilter.COOKIE_NAME, admin)
                    .put(Entity.entity(multiPart, multiPart.getMediaType()))).getString("id");
        }
        String uploaded = create(admin, new Form().param("name", "Uploaded icon").param("icon", "set:" + iconId));
        String emoji = create(admin, new Form().param("name", "Emoji icon").param("icon", STAR));
        Assertions.assertEquals("set:" + iconId, read(admin, uploaded).getString("icon"));

        JsonObject deleted = ok(request("/tag/icon/" + iconId, admin).delete());

        Assertions.assertEquals(0, deleted.getInt("tags"), "the reported number still counts tags only");
        Assertions.assertFalse(read(admin, uploaded).containsKey("icon"));
        Assertions.assertEquals(STAR, read(admin, emoji).getString("icon"), "another icon is left alone");
    }

    /** Creating, changing and deleting a type are recorded in the history. */
    @Test
    public void testChangesAreAudited() {
        String admin = adminToken();
        String id = create(admin, new Form().param("name", "Audited"));
        ok(post(admin, id, new Form().param("name", "Audited twice")));
        ok(delete(admin, id));

        String sql = "select count(*) from T_AUDIT_LOG where LOG_CLASSENTITY_C = 'DocumentType' and LOG_IDENTITY_C = ?1";
        Assertions.assertEquals(3, count(sql, id));
        Assertions.assertEquals(200, target().path("/auditlog").queryParam("class", "DocumentType").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, admin).get().getStatus());
    }
}
