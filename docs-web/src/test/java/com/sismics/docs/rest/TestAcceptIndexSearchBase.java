package com.sismics.docs.rest;

import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.glassfish.jersey.media.multipart.FormDataMultiPart;
import org.glassfish.jersey.media.multipart.MultiPartFeature;
import org.glassfish.jersey.media.multipart.file.StreamDataBodyPart;
import org.junit.jupiter.api.Assertions;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Shared steps of the search tests on tag names and comments: everything goes through the HTTP API.
 *
 * <p>Index updates run after the request that caused them, so a search result is always awaited, never
 * read once. Every test uses its own users and its own words, because the classes share one database.
 */
public abstract class TestAcceptIndexSearchBase extends BaseJerseyTest {
    protected static final String COOKIE = TokenBasedSecurityFilter.COOKIE_NAME;

    // --- Fixtures ---

    protected String newUser(String username, String... groups) {
        clientUtil.createUser(username, groups);
        return clientUtil.login(username);
    }

    protected String createTag(String token, String name) {
        return createTag(token, name, null);
    }

    protected String createTag(String token, String name, String parentId) {
        Form form = new Form().param("name", name).param("color", "#3399cc");
        if (parentId != null) {
            form.param("parent", parentId);
        }
        return target().path("/tag").request().cookie(COOKIE, token)
                .put(Entity.form(form), JsonObject.class).getString("id");
    }

    protected void renameTag(String token, String tagId, String name) {
        assertStatus(200, target().path("/tag/" + tagId).request().cookie(COOKIE, token)
                .post(Entity.form(new Form().param("name", name).param("color", "#3399cc"))));
    }

    protected void deleteTag(String token, String tagId) {
        assertStatus(200, target().path("/tag/" + tagId).request().cookie(COOKIE, token).delete());
    }

    protected String createDocument(String token, String title, String... tagIds) {
        return target().path("/document").request().cookie(COOKIE, token)
                .put(Entity.form(documentForm(title, tagIds)), JsonObject.class).getString("id");
    }

    /** Saves the document with exactly these tags. */
    protected void saveDocument(String token, String documentId, String title, String... tagIds) {
        Form form = documentForm(title, tagIds);
        if (tagIds.length == 0) {
            form.param("tags_reset", "true");
        }
        assertStatus(200, target().path("/document/" + documentId).request().cookie(COOKIE, token)
                .post(Entity.form(form)));
    }

    private static Form documentForm(String title, String... tagIds) {
        Form form = new Form().param("title", title).param("language", "eng");
        for (String tagId : tagIds) {
            form.param("tags", tagId);
        }
        return form;
    }

    protected void trash(String token, String documentId) {
        assertStatus(200, target().path("/document/" + documentId).request().cookie(COOKIE, token).delete());
    }

    protected void restore(String token, String documentId) {
        assertStatus(200, target().path("/document/" + documentId + "/restore").request().cookie(COOKIE, token)
                .post(Entity.form(new Form())));
    }

    protected Response putComment(String token, String documentId, String content) {
        return target().path("/comment").request().cookie(COOKIE, token)
                .put(Entity.form(new Form().param("id", documentId).param("content", content)));
    }

    protected Response postComment(String token, String commentId, String content) {
        return target().path("/comment/" + commentId).request().cookie(COOKIE, token)
                .post(Entity.form(new Form().param("content", content)));
    }

    protected String addComment(String token, String documentId, String content) {
        Response response = putComment(token, documentId, content);
        Assertions.assertEquals(200, response.getStatus());
        return response.readEntity(JsonObject.class).getString("id");
    }

    protected void editComment(String token, String commentId, String content) {
        assertStatus(200, postComment(token, commentId, content));
    }

    protected void deleteComment(String token, String commentId) {
        assertStatus(200, target().path("/comment/" + commentId).request().cookie(COOKIE, token).delete());
    }

    /** Attaches a small text file and returns its id. */
    protected String addTextFile(String token, String documentId, String filename, String content) throws IOException {
        try (FormDataMultiPart multiPart = new FormDataMultiPart()) {
            multiPart.field("id", documentId).bodyPart(new StreamDataBodyPart("file",
                    new ByteArrayInputStream(content.getBytes(StandardCharsets.UTF_8)), filename));
            return target().register(MultiPartFeature.class).path("/file").request().cookie(COOKIE, token)
                    .put(Entity.entity(multiPart, MediaType.MULTIPART_FORM_DATA_TYPE), JsonObject.class)
                    .getString("id");
        }
    }

    /** Grants a permission and returns the id of the user or group, as the revocation needs it. */
    protected String grant(String token, String sourceId, String perm, String type, String targetName) {
        return target().path("/acl").request().cookie(COOKIE, token)
                .put(Entity.form(new Form().param("source", sourceId).param("perm", perm)
                        .param("target", targetName).param("type", type)), JsonObject.class)
                .getString("id");
    }

    protected String grantRead(String token, String sourceId, String username) {
        return grant(token, sourceId, "READ", "USER", username);
    }

    protected void revokeRead(String token, String sourceId, String targetId) {
        assertStatus(200, target().path("/acl/" + sourceId + "/READ/" + targetId).request()
                .cookie(COOKIE, token).delete());
    }

    protected static void assertStatus(int expected, Response response) {
        Assertions.assertEquals(expected, response.getStatus(), () -> response.readEntity(String.class));
    }

    // --- Searching ---

    /** A search through the form endpoint, where operators and spaces need no care with URL encoding. */
    protected JsonObject search(String token, String query) {
        return searchBy(token, "search", query);
    }

    protected JsonObject searchBy(String token, String parameter, String value) {
        Response response = target().path("/document/list").request().cookie(COOKIE, token)
                .post(Entity.form(new Form().param("limit", "100").param(parameter, value)));
        Assertions.assertEquals(200, response.getStatus());
        return response.readEntity(JsonObject.class);
    }

    protected static Set<String> ids(JsonObject result) {
        Set<String> ids = new LinkedHashSet<>();
        for (JsonValue document : result.getJsonArray("documents")) {
            ids.add(document.asJsonObject().getString("id"));
        }
        return ids;
    }

    protected static JsonObject row(JsonObject result, String documentId) {
        for (JsonValue document : result.getJsonArray("documents")) {
            if (documentId.equals(document.asJsonObject().getString("id"))) {
                return document.asJsonObject();
            }
        }
        return null;
    }

    protected static List<String> suggestions(JsonObject result) {
        List<String> suggestions = new ArrayList<>();
        JsonArray array = result.getJsonArray("suggestions");
        for (int i = 0; i < array.size(); i++) {
            suggestions.add(array.getString(i));
        }
        return suggestions;
    }

    /** Waits until the caller's search returns exactly these documents, in the list and in the total. */
    protected void awaitResult(String token, String query, String... documentIds) throws InterruptedException {
        awaitResultBy(token, "search", query, documentIds);
    }

    protected void awaitResultBy(String token, String parameter, String value, String... documentIds)
            throws InterruptedException {
        Set<String> expected = Set.of(documentIds);
        AtomicReference<String> last = new AtomicReference<>("no answer");
        awaitCondition(() -> parameter + "=[" + value + "] must return exactly " + expected + ", last answer: "
                + last.get(), () -> {
            JsonObject result = searchBy(token, parameter, value);
            last.set("total " + result.getInt("total") + ", documents " + ids(result));
            return expected.equals(ids(result)) && result.getInt("total") == expected.size();
        });
    }

    /** One read, for what has to be true already. */
    protected void assertResult(String token, String query, String... documentIds) {
        JsonObject result = search(token, query);
        Assertions.assertEquals(Set.of(documentIds), ids(result), "documents of search=[" + query + "]");
        Assertions.assertEquals(documentIds.length, result.getInt("total"), "total of search=[" + query + "]");
    }
}
