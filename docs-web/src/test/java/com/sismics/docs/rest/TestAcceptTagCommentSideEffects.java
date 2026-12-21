package com.sismics.docs.rest;

import com.sun.net.httpserver.HttpServer;
import com.sismics.docs.core.util.WebhookUtil;
import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * What comment and tag changes must not cause, and what a refused request must not change.
 */
public class TestAcceptTagCommentSideEffects extends TestAcceptIndexSearchBase {
    /**
     * Commenting, and renaming or deleting a tag on somebody else's document, makes nobody a contributor.
     * An edit of the document does, which shows that the list would tell.
     */
    @Test
    public void testCommentAndTagChangesAddNoContributor() throws Exception {
        String owner = newUser("accept_side_owner");
        String commenter = newUser("accept_side_comment");
        String tagger = newUser("accept_side_tag");
        String editor = newUser("accept_side_edit");
        String tagId = createTag(tagger, "Bernstein");
        grantRead(tagger, tagId, "accept_side_owner");
        String documentId = createDocument(owner, "Akte eins", tagId);
        grantRead(owner, documentId, "accept_side_comment");
        grantRead(owner, documentId, "accept_side_edit");
        grant(owner, documentId, "WRITE", "USER", "accept_side_edit");
        Assertions.assertEquals(Set.of("accept_side_owner"), contributors(owner, documentId));

        String commentId = addComment(commenter, documentId, "Erste Fassung");
        editComment(commenter, commentId, "Zweite Fassung");
        deleteComment(commenter, commentId);
        renameTag(tagger, tagId, "Karneol");
        deleteTag(tagger, tagId);
        awaitAsyncQuiescence("background work after the comment and tag changes");
        Assertions.assertEquals(Set.of("accept_side_owner"), contributors(owner, documentId),
                "comment and tag changes add no contributor");

        saveDocument(editor, documentId, "Akte eins, neuer Titel");
        awaitCondition("an edit adds the editor as a contributor", () ->
                Set.of("accept_side_owner", "accept_side_edit").equals(contributors(owner, documentId)));
    }

    /**
     * The same changes send no document-updated webhook. The edit at the end sends exactly one.
     */
    @Test
    public void testCommentAndTagChangesSendNoUpdatedWebhook() throws Exception {
        List<String> payloads = new CopyOnWriteArrayList<>();
        HttpServer receiver = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        receiver.createContext("/", exchange -> {
            payloads.add(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        receiver.start();
        // Loopback receivers are refused unless private targets are allowed
        System.setProperty(WebhookUtil.ALLOW_PRIVATE_PROPERTY, "true");
        String adminToken = adminToken();
        String url = "http://localhost:" + receiver.getAddress().getPort() + "/";
        try {
            assertStatus(200, target().path("/webhook").request().cookie(COOKIE, adminToken)
                    .put(Entity.form(new Form().param("event", "DOCUMENT_UPDATED").param("url", url))));
            String token = newUser("accept_side_hook");
            String tagId = createTag(token, "Malachit");
            String documentId = createDocument(token, "Akte zwei", tagId);

            String commentId = addComment(token, documentId, "Erste Fassung");
            editComment(token, commentId, "Zweite Fassung");
            deleteComment(token, commentId);
            renameTag(token, tagId, "Türkis");
            deleteTag(token, tagId);
            awaitAsyncQuiescence("background work after the comment and tag changes");
            Assertions.assertEquals(List.of(), payloads, "comment and tag changes send no webhook");

            saveDocument(token, documentId, "Akte zwei, neuer Titel");
            awaitCondition(() -> "an edit sends the webhook, received: " + payloads,
                    () -> payloads.size() == 1 && payloads.get(0).contains(documentId));
        } finally {
            deleteWebhooks(adminToken, url);
            System.clearProperty(WebhookUtil.ALLOW_PRIVATE_PROPERTY);
            receiver.stop(0);
        }
    }

    /**
     * The refusals and their status codes.
     */
    @Test
    public void testRefusedRequestsKeepTheirStatus() {
        String owner = newUser("accept_side_refuse_a");
        String stranger = newUser("accept_side_refuse_b");
        String tagId = createTag(owner, "Saphir");
        String documentId = createDocument(owner, "Akte drei", tagId);
        String commentId = addComment(owner, documentId, "Bestehende Notiz");
        String tooLong = "x".repeat(4001);

        assertStatus(400, putComment(owner, documentId, ""));
        assertStatus(400, putComment(owner, documentId, tooLong));
        assertStatus(400, postComment(owner, commentId, ""));
        assertStatus(400, postComment(owner, commentId, tooLong));
        for (String name : List.of("zwei worte", "doppel:punkt", "stern*")) {
            Form form = new Form().param("name", name).param("color", "#3399cc");
            assertStatus(400, target().path("/tag").request().cookie(COOKIE, owner).put(Entity.form(form)));
            assertStatus(400, target().path("/tag/" + tagId).request().cookie(COOKIE, owner)
                    .post(Entity.form(form)));
        }

        // Signed in, but without access
        Form rename = new Form().param("name", "Topas").param("color", "#3399cc");
        assertStatus(404, putComment(stranger, documentId, "Fremde Notiz"));
        assertStatus(404, postComment(stranger, commentId, "Fremde Notiz"));
        assertStatus(404, target().path("/comment/" + commentId).request().cookie(COOKIE, stranger).delete());
        assertStatus(404, target().path("/tag/" + tagId).request().cookie(COOKIE, stranger)
                .post(Entity.form(rename)));
        assertStatus(404, target().path("/tag/" + tagId).request().cookie(COOKIE, stranger).delete());

        // Not signed in
        assertStatus(403, target().path("/comment").request()
                .put(Entity.form(new Form().param("id", documentId).param("content", "Fremde Notiz"))));
        assertStatus(403, target().path("/tag/" + tagId).request().post(Entity.form(rename)));
        assertStatus(403, target().path("/document/list").queryParam("search", "Saphir").request().get());
    }

    /**
     * Refused texts and names never become searchable, and the stored ones stay. All background work has
     * ended before that is checked, and an accepted comment shows that it did run.
     */
    @Test
    public void testRefusedRequestsChangeNothingInTheSearch() throws Exception {
        String owner = newUser("accept_side_keep_a");
        String stranger = newUser("accept_side_keep_b");
        String tagId = createTag(owner, "Rubin");
        String documentId = createDocument(owner, "Akte vier", tagId);
        String commentId = addComment(owner, documentId, "Originalnotiz");
        awaitResult(owner, "Rubin", documentId);
        awaitResult(owner, "Originalnotiz", documentId);

        String tooLong = "Verboten " + "x".repeat(3992);
        Assertions.assertEquals(4001, tooLong.length());
        assertStatus(400, putComment(owner, documentId, tooLong));
        assertStatus(400, postComment(owner, commentId, tooLong));
        assertStatus(404, putComment(stranger, documentId, "Einschleichen"));
        assertStatus(404, postComment(stranger, commentId, "Einschleichen"));
        assertStatus(404, target().path("/comment/" + commentId).request().cookie(COOKIE, stranger).delete());
        assertStatus(400, target().path("/tag/" + tagId).request().cookie(COOKIE, owner)
                .post(Entity.form(new Form().param("name", "Opal Jaspis").param("color", "#3399cc"))));
        assertStatus(404, target().path("/tag/" + tagId).request().cookie(COOKIE, stranger)
                .post(Entity.form(new Form().param("name", "Lapislazuli").param("color", "#3399cc"))));
        assertStatus(404, target().path("/tag/" + tagId).request().cookie(COOKIE, stranger).delete());

        String control = createDocument(owner, "Akte fünf");
        addComment(owner, control, "Gegenprobe");
        awaitResult(owner, "Gegenprobe", control);
        awaitAsyncQuiescence("background work after the refused requests");
        for (String word : List.of("Verboten", "Einschleichen", "Jaspis", "Lapislazuli")) {
            assertResult(owner, word);
        }
        assertResult(owner, "Rubin", documentId);
        assertResult(owner, "Originalnotiz", documentId);
    }

    private Set<String> contributors(String token, String documentId) {
        Set<String> usernames = new TreeSet<>();
        JsonObject document = target().path("/document/" + documentId).request().cookie(COOKIE, token)
                .get(JsonObject.class);
        for (JsonValue contributor : document.getJsonArray("contributors")) {
            usernames.add(contributor.asJsonObject().getString("username"));
        }
        return usernames;
    }

    private void deleteWebhooks(String adminToken, String url) {
        JsonObject webhooks = target().path("/webhook").request().cookie(COOKIE, adminToken).get(JsonObject.class);
        for (JsonValue value : webhooks.getJsonArray("webhooks")) {
            JsonObject webhook = value.asJsonObject();
            if (url.equals(webhook.getString("url"))) {
                target().path("/webhook/" + webhook.getString("id")).request().cookie(COOKIE, adminToken).delete();
            }
        }
    }
}
