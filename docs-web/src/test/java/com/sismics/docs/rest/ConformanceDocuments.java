package com.sismics.docs.rest;

import com.sismics.docs.core.constant.MetadataType;
import com.sismics.docs.rest.util.ClientUtil;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.Invocation;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Form;
import org.glassfish.jersey.media.multipart.FormDataMultiPart;
import org.glassfish.jersey.media.multipart.MultiPartFeature;

import java.util.List;

/**
 * The documents the conformance cases of {@link TestOpenApiConformance} read: a full one that has whatever a
 * document can have, and a bare one that has only what it must have. Both belong to the same user.
 */
final class ConformanceDocuments {
    /** In the title and in the file content of the full document, so it gives a suggestion and a highlight. */
    static final String SEARCH = "full:document";

    final String ownerToken;

    /** The token of a user who may read the full document, but not change it. */
    final String readerToken;

    final String fullId;

    final String bareId;

    /** A link to the full document that has no name. */
    final String shareId;

    private final WebTarget api;

    ConformanceDocuments(WebTarget api, ClientUtil clientUtil, String adminToken) throws Exception {
        this.api = api;
        clientUtil.createUser("conformance_owner");
        clientUtil.createUser("conformance_reader");
        ownerToken = clientUtil.login("conformance_owner");
        readerToken = clientUtil.login("conformance_reader");

        Form full = new Form().param("title", "Full document").param("language", "eng");
        for (String property : List.of("description", "subject", "identifier", "publisher", "format", "source",
                "type", "coverage", "rights")) {
            full.param(property, "Some " + property);
        }
        full.param("tags", put(ownerToken, "/tag", new Form().param("name", "with_icon").param("color", "#ff0000")
                .param("icon", "emoji:\uD83D\uDE80")));
        full.param("tags", put(ownerToken, "/tag", new Form().param("name", "without_icon").param("color", "#00ff00")));
        full.param("relations", createDocument(new Form().param("title", "Related").param("language", "eng")));
        for (MetadataType type : MetadataType.values()) {
            Form field = new Form().param("name", "conformance " + type).param("type", type.name());
            if (type == MetadataType.VOCABULARY) {
                field.param("vocabulary", "type");
            }
            full.param("metadata_id", put(adminToken, "/metadata", field));
            full.param("metadata_value", switch (type) {
                case STRING -> "text";
                case INTEGER -> "42";
                case FLOAT -> "3.5";
                case DATE -> "1600000000000";
                case BOOLEAN -> "true";
                case VOCABULARY -> "Collection";
            });
        }
        fullId = createDocument(full);
        bareId = createDocument(new Form().param("title", "Bare").param("language", "eng"));

        String namedFileId = clientUtil.addFileToDocument(BaseJerseyTest.FILE_DOCUMENT_TXT, ownerToken, fullId);
        try (FormDataMultiPart upload = new FormDataMultiPart()) {
            upload.field("id", fullId).field("file", "A part without a file name");
            as(ownerToken, api.register(MultiPartFeature.class).path("/file"))
                    .put(Entity.entity(upload, upload.getMediaType()), JsonObject.class);
        }
        post(ownerToken, "/document/" + fullId + "/cover", new Form().param("file", namedFileId));
        put(ownerToken, "/favorite/" + fullId, new Form());
        put(ownerToken, "/acl", new Form().param("source", fullId).param("perm", "READ")
                .param("target", "conformance_reader").param("type", "USER"));
        shareId = put(ownerToken, "/share", new Form().param("id", fullId));
        // A second link with a last day, so that the owner's view shows its expiry_date and expired
        put(ownerToken, "/share", new Form().param("id", fullId).param("expiry_date", "2099-12-31"));
        // An administrator may start a workflow on any document
        post(adminToken, "/route/start", new Form().param("documentId", fullId).param("routeModelId",
                put(adminToken, "/routemodel", new Form().param("name", "conformance").param("steps", """
                        [{"type": "VALIDATE", "name": "Check", "transitions": [{"name": "VALIDATED", "actions": []}],
                          "target": {"name": "conformance_owner", "type": "USER"}}]"""))));

        // The server indexes the files and picks the main file after it has answered the uploads
        BaseJerseyTest.awaitCondition("the full document was never found by its file content", () ->
                as(ownerToken, api.path("/document/list").queryParam("search", SEARCH)).get(JsonObject.class)
                        .getJsonArray("documents").getValuesAs(JsonObject.class).stream()
                        .anyMatch(document -> fullId.equals(document.getString("id"))
                                && !document.isNull("highlight")
                                && !document.isNull("file_id")));
    }

    /** Creates a document of the owner. */
    String createDocument(Form form) {
        return put(ownerToken, "/document", form);
    }

    /** Creates a document of the owner and moves it to the trash. */
    String createTrashedDocument(Form form) {
        String id = createDocument(form);
        as(ownerToken, api.path("/document/" + id)).delete(JsonObject.class);
        return id;
    }

    private String put(String token, String path, Form form) {
        return as(token, api.path(path)).put(Entity.form(form), JsonObject.class).getString("id", null);
    }

    private void post(String token, String path, Form form) {
        as(token, api.path(path)).post(Entity.form(form), JsonObject.class);
    }

    private static Invocation.Builder as(String token, WebTarget api) {
        return api.request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token);
    }
}
