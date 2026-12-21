package com.sismics.docs.rest;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.Map;
import java.util.TreeMap;

import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.Invocation;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import com.sismics.util.filter.TokenBasedSecurityFilter;

/**
 * Share links with an expiry date: a link works through the end of its last day in the server's time zone,
 * and afterwards grants nothing, while every other right of the caller keeps working.
 */
public class TestShareExpiry extends BaseJerseyTest {

    /** A document of {@code owner} with one image file and one comment. */
    private record Fixture(String token, String documentId, String fileId) {
    }

    private Fixture fixture(String owner) throws Exception {
        clientUtil.createUser(owner);
        String token = clientUtil.login(owner);
        String documentId = clientUtil.createDocument(token);
        String fileId = clientUtil.addFileToDocument(FILE_PIA_00452_JPG, token, documentId);
        target().path("/comment").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form().param("id", documentId).param("content", "A comment")), JsonObject.class);
        return new Fixture(token, documentId, fileId);
    }

    private static String today() {
        return LocalDate.now(ZoneId.systemDefault()).toString();
    }

    private static String yesterday() {
        return LocalDate.now(ZoneId.systemDefault()).minusDays(1).toString();
    }

    private Response createShare(Fixture f, String expiryDate) {
        Form form = new Form().param("id", f.documentId()).param("name", "link");
        if (expiryDate != null) {
            form.param("expiry_date", expiryDate);
        }
        return target().path("/share").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, f.token())
                .put(Entity.form(form));
    }

    private String share(Fixture f, String expiryDate) {
        Response response = createShare(f, expiryDate);
        Assertions.assertEquals(200, response.getStatus());
        return response.readEntity(JsonObject.class).getString("id");
    }

    private Response updateShare(String token, String shareId, String expiryDate) {
        return target().path("/share/" + shareId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(new Form().param("expiry_date", expiryDate)));
    }

    /** The six reads a share id unlocks, by name, each answering its HTTP status. */
    private Map<String, Integer> sixConsumers(Fixture f, String shareId, String token) {
        Map<String, WebTarget> targets = new TreeMap<>();
        targets.put("1 document detail", target().path("/document/" + f.documentId()));
        targets.put("2 pdf export", target().path("/document/" + f.documentId() + "/pdf")
                .queryParam("margin", "10").queryParam("metadata", "true").queryParam("fitimagetopage", "true"));
        targets.put("3 comments", target().path("/comment/" + f.documentId()));
        targets.put("4 file list", target().path("/file/list").queryParam("id", f.documentId()));
        targets.put("5 file data", target().path("/file/" + f.fileId() + "/data"));
        targets.put("6 file archive", target().path("/file/zip").queryParam("id", f.documentId()));
        Map<String, Integer> statuses = new TreeMap<>();
        for (Map.Entry<String, WebTarget> entry : targets.entrySet()) {
            WebTarget target = entry.getValue();
            if (shareId != null) {
                target = target.queryParam("share", shareId);
            }
            Invocation.Builder request = target.request();
            if (token != null) {
                request = request.cookie(TokenBasedSecurityFilter.COOKIE_NAME, token);
            }
            try (Response response = request.get()) {
                statuses.put(entry.getKey(), response.getStatus());
            }
        }
        return statuses;
    }

    private static Map<String, Integer> all(int status) {
        Map<String, Integer> statuses = new TreeMap<>();
        for (String name : new String[] {"1 document detail", "2 pdf export", "3 comments", "4 file list",
                "5 file data", "6 file archive"}) {
            statuses.put(name, status);
        }
        return statuses;
    }

    private static Map<String, Integer> denied() {
        Map<String, Integer> statuses = all(404);
        // The file data route answers a refused read with 403, as it did before expiry existed.
        statuses.put("5 file data", 403);
        return statuses;
    }

    private JsonObject documentAs(Fixture f, String token) {
        return target().path("/document/" + f.documentId()).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
    }

    private static JsonObject shareAcl(JsonObject document, String shareId) {
        for (JsonValue value : document.getJsonArray("acls")) {
            JsonObject acl = value.asJsonObject();
            if (shareId.equals(acl.getString("id")) && "SHARE".equals(acl.getString("type"))) {
                return acl;
            }
        }
        return null;
    }

    @Test
    public void linkExpiringTodayStillOpensAllSixReads() throws Exception {
        Fixture f = fixture("expiry_today");
        String shareId = share(f, today());
        Assertions.assertEquals(all(200), sixConsumers(f, shareId, null));
    }

    @Test
    public void linkThatExpiredYesterdayOpensNoneOfTheSixReads() throws Exception {
        Fixture f = fixture("expiry_past");
        String shareId = share(f, null);
        Assertions.assertEquals(all(200), sixConsumers(f, shareId, null), "before the expiry");

        Assertions.assertEquals(200, updateShare(f.token(), shareId, yesterday()).getStatus());
        Assertions.assertEquals(denied(), sixConsumers(f, shareId, null), "after the expiry");

        // Clearing the date makes the same link work again.
        Assertions.assertEquals(200, updateShare(f.token(), shareId, "").getStatus());
        Assertions.assertEquals(all(200), sixConsumers(f, shareId, null), "after clearing the expiry");
    }

    @Test
    public void ownReadRightOutlivesAnExpiredLink() throws Exception {
        Fixture f = fixture("expiry_reader_owner");
        clientUtil.createUser("expiry_reader");
        String readerToken = clientUtil.login("expiry_reader");
        target().path("/acl").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, f.token())
                .put(Entity.form(new Form().param("source", f.documentId()).param("perm", "READ")
                        .param("target", "expiry_reader").param("type", "USER")), JsonObject.class);
        String shareId = share(f, yesterday());

        Assertions.assertEquals(denied(), sixConsumers(f, shareId, null), "anonymous");
        Assertions.assertEquals(all(200), sixConsumers(f, shareId, readerToken), "reader with the expired link");
        Assertions.assertEquals(all(200), sixConsumers(f, null, readerToken), "reader without a link");
    }

    @Test
    public void twoLinksWithDifferentExpiryNeverRevealEachOther() throws Exception {
        Fixture f = fixture("expiry_two");
        String expired = share(f, yesterday());
        String open = share(f, null);
        String later = share(f, LocalDate.now(ZoneId.systemDefault()).plusDays(30).toString());

        Assertions.assertEquals(denied(), sixConsumers(f, expired, null), "expired link");
        Assertions.assertEquals(all(200), sixConsumers(f, open, null), "open link");
        Assertions.assertEquals(all(200), sixConsumers(f, later, null), "link expiring later");

        JsonObject throughOpen = target().path("/document/" + f.documentId()).queryParam("share", open)
                .request().get(JsonObject.class);
        Assertions.assertNull(shareAcl(throughOpen, expired), "the expired link is not shown through another");
        Assertions.assertNull(shareAcl(throughOpen, later), "the later link is not shown through another");
        JsonObject throughLater = target().path("/document/" + f.documentId()).queryParam("share", later)
                .request().get(JsonObject.class);
        Assertions.assertNull(shareAcl(throughLater, open), "the open link is not shown through another");
        Assertions.assertNull(shareAcl(throughLater, expired), "the expired link is not shown through another");
    }

    @Test
    public void expiredLinkDoesNotMakeTheDocumentShared() throws Exception {
        Fixture f = fixture("expiry_shared");
        String shareId = share(f, yesterday());
        Assertions.assertFalse(documentAs(f, f.token()).getBoolean("shared"), "detail, expired link only");
        Assertions.assertEquals(0, sharedSearch(f.token()), "search shared:yes, expired link only");
        Assertions.assertFalse(listedDocument(f).getBoolean("shared"), "list, expired link only");

        Assertions.assertEquals(200, updateShare(f.token(), shareId, today()).getStatus());
        Assertions.assertTrue(documentAs(f, f.token()).getBoolean("shared"), "detail, link expiring today");
        Assertions.assertEquals(1, sharedSearch(f.token()), "search shared:yes, link expiring today");
        Assertions.assertTrue(listedDocument(f).getBoolean("shared"), "list, link expiring today");
    }

    private int sharedSearch(String token) {
        return target().path("/document/list").queryParam("search", "shared:yes").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class).getJsonArray("documents").size();
    }

    private JsonObject listedDocument(Fixture f) {
        JsonArray documents = target().path("/document/list").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, f.token())
                .get(JsonObject.class).getJsonArray("documents");
        for (JsonValue value : documents) {
            if (f.documentId().equals(value.asJsonObject().getString("id"))) {
                return value.asJsonObject();
            }
        }
        throw new AssertionError("document not listed");
    }

    @Test
    public void ownerSeesChangesAndRemovesAnExpiredLink() throws Exception {
        Fixture f = fixture("expiry_owner");
        Response created = createShare(f, yesterday());
        Assertions.assertEquals(200, created.getStatus());
        JsonObject createdJson = created.readEntity(JsonObject.class);
        Assertions.assertEquals(yesterday(), createdJson.getString("expiry_date"));
        Assertions.assertTrue(createdJson.getBoolean("expired"));
        String shareId = createdJson.getString("id");

        JsonObject acl = shareAcl(documentAs(f, f.token()), shareId);
        Assertions.assertNotNull(acl, "the owner still lists the expired link");
        Assertions.assertEquals(yesterday(), acl.getString("expiry_date"));
        Assertions.assertTrue(acl.getBoolean("expired"));

        Response changed = updateShare(f.token(), shareId, today());
        Assertions.assertEquals(200, changed.getStatus());
        JsonObject changedJson = changed.readEntity(JsonObject.class);
        Assertions.assertEquals(today(), changedJson.getString("expiry_date"));
        Assertions.assertFalse(changedJson.getBoolean("expired"));
        acl = shareAcl(documentAs(f, f.token()), shareId);
        Assertions.assertEquals(today(), acl.getString("expiry_date"));
        Assertions.assertFalse(acl.getBoolean("expired"));

        Assertions.assertEquals(200, updateShare(f.token(), shareId, "").getStatus());
        acl = shareAcl(documentAs(f, f.token()), shareId);
        Assertions.assertFalse(acl.containsKey("expiry_date"), "a cleared link has no expiry");
        Assertions.assertFalse(acl.containsKey("expired"));

        Assertions.assertEquals(200, updateShare(f.token(), shareId, yesterday()).getStatus());
        JsonObject deleted = target().path("/share/" + shareId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, f.token())
                .delete(JsonObject.class);
        Assertions.assertEquals("ok", deleted.getString("status"));
        Assertions.assertNull(shareAcl(documentAs(f, f.token()), shareId), "removed");

        // A change that arrives after the removal finds nothing to change.
        Response late = updateShare(f.token(), shareId, today());
        Assertions.assertEquals(400, late.getStatus());
        Assertions.assertEquals("ShareNotFound", late.readEntity(JsonObject.class).getString("type"));
        Assertions.assertEquals(denied(), sixConsumers(f, shareId, null), "a removed link stays removed");
    }

    @Test
    public void onlyAWriterChangesTheExpiryAndOnlyToADate() throws Exception {
        Fixture f = fixture("expiry_guard");
        String shareId = share(f, null);
        clientUtil.createUser("expiry_stranger");
        String strangerToken = clientUtil.login("expiry_stranger");

        Response stranger = updateShare(strangerToken, shareId, yesterday());
        Assertions.assertEquals(400, stranger.getStatus());
        Assertions.assertEquals("DocumentNotFound", stranger.readEntity(JsonObject.class).getString("type"));
        Assertions.assertEquals(all(200), sixConsumers(f, shareId, null), "the stranger changed nothing");

        Response anonymous = target().path("/share/" + shareId).request()
                .post(Entity.form(new Form().param("expiry_date", yesterday())));
        Assertions.assertEquals(403, anonymous.getStatus());

        for (String bad : new String[] {"2026-13-01", "tomorrow", "2026-1-5", "1700000000000"}) {
            Response invalid = updateShare(f.token(), shareId, bad);
            Assertions.assertEquals(400, invalid.getStatus(), bad);
            Assertions.assertEquals("ValidationError", invalid.readEntity(JsonObject.class).getString("type"), bad);
            Response invalidCreate = createShare(f, bad);
            Assertions.assertEquals(400, invalidCreate.getStatus(), bad);
        }

        Response missing = updateShare(f.token(), "00000000-0000-0000-0000-000000000000", today());
        Assertions.assertEquals(400, missing.getStatus());
        Assertions.assertEquals("ShareNotFound", missing.readEntity(JsonObject.class).getString("type"));
    }

    /**
     * Whatever arrives through a link is revalidated, dated or not: a link that gets a last day later must not
     * live on in a cache filled while it had none. A signed-in user's own reads keep the long cache.
     */
    @Test
    public void fileDataThroughAnyLinkIsRevalidated() throws Exception {
        Fixture f = fixture("expiry_cache");
        String expiring = share(f, today());
        String open = share(f, null);

        for (String shareId : new String[] {expiring, open}) {
            for (String size : new String[] {null, "web", "thumb"}) {
                WebTarget target = target().path("/file/" + f.fileId() + "/data").queryParam("share", shareId);
                if (size != null) {
                    target = target.queryParam("size", size);
                }
                try (Response response = target.request().get()) {
                    String what = (shareId.equals(open) ? "open link" : "expiring link") + ", size " + size;
                    Assertions.assertEquals(200, response.getStatus(), what);
                    String cacheControl = response.getHeaderString(HttpHeaders.CACHE_CONTROL);
                    Assertions.assertTrue(cacheControl.contains("no-cache") || cacheControl.contains("no-store"),
                            what + ": " + cacheControl);
                    Assertions.assertFalse(cacheControl.contains("max-age"), what + ": " + cacheControl);
                    Assertions.assertEquals("0", response.getHeaderString(HttpHeaders.EXPIRES), what);
                }
            }
        }

        // The same URL that a browser may have kept is refused once the link expires.
        Assertions.assertEquals(200, updateShare(f.token(), open, yesterday()).getStatus());
        try (Response response = target().path("/file/" + f.fileId() + "/data").queryParam("share", open)
                .request().get()) {
            Assertions.assertEquals(403, response.getStatus());
        }

        try (Response response = target().path("/file/" + f.fileId() + "/data").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, f.token()).get()) {
            Assertions.assertEquals("private", response.getHeaderString(HttpHeaders.CACHE_CONTROL),
                    "the owner keeps the long cache");
            Assertions.assertNotEquals("0", response.getHeaderString(HttpHeaders.EXPIRES));
        }
    }

    /** A change has to name the last day; only an explicitly empty value removes it. */
    @Test
    public void changeWithoutTheFieldIsRefused() throws Exception {
        Fixture f = fixture("expiry_required");
        String shareId = share(f, yesterday());
        Response response = target().path("/share/" + shareId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, f.token())
                .post(Entity.form(new Form()));
        Assertions.assertEquals(400, response.getStatus());
        Assertions.assertEquals("ValidationError", response.readEntity(JsonObject.class).getString("type"));
        Assertions.assertEquals(denied(), sixConsumers(f, shareId, null), "the expired link stays expired");
    }

    /** An account whose only link has expired shares nothing, so it may delete itself. */
    @Test
    public void expiredLinkDoesNotBlockDeletingTheAccount() throws Exception {
        Fixture f = fixture("expiry_selfdelete");
        share(f, yesterday());
        Response response = target().path("/user").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, f.token()).delete();
        Assertions.assertEquals(200, response.getStatus(), response.readEntity(String.class));

        Fixture g = fixture("expiry_selfdelete_open");
        share(g, today());
        Response refused = target().path("/user").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, g.token()).delete();
        Assertions.assertEquals(400, refused.getStatus());
        Assertions.assertEquals("SharedDocumentsError", refused.readEntity(JsonObject.class).getString("type"));
    }
}
