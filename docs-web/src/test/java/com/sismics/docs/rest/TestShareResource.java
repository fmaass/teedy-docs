package com.sismics.docs.rest;

import java.io.InputStream;
import java.util.Set;
import java.util.TreeSet;

import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.Response.Status;

import org.glassfish.jersey.media.multipart.FormDataMultiPart;
import org.glassfish.jersey.media.multipart.MultiPartFeature;
import org.glassfish.jersey.media.multipart.file.StreamDataBodyPart;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import com.google.common.io.ByteStreams;
import com.google.common.io.Resources;
import com.sismics.docs.core.constant.AclType;
import com.sismics.docs.core.constant.PermType;
import com.sismics.docs.core.dao.AclDao;
import com.sismics.docs.core.dao.AuditLogDao;
import com.sismics.docs.core.dao.ShareDao;
import com.sismics.docs.core.dao.criteria.AuditLogCriteria;
import com.sismics.docs.core.dao.dto.AuditLogDto;
import com.sismics.docs.core.model.jpa.Acl;
import com.sismics.docs.core.model.jpa.Share;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.filter.TokenBasedSecurityFilter;

/**
 * Exhaustive test of the share resource.
 * 
 * @author bgamard
 */
public class TestShareResource extends BaseJerseyTest {
    /**
     * Test the share resource.
     * 
     * @throws Exception
     */
    @Test
    public void testShareResource() throws Exception {
        // Login share1
        clientUtil.createUser("share1");
        String share1Token = clientUtil.login("share1");
        
        // Create a document
        JsonObject json = target().path("/document").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, share1Token)
                .put(Entity.form(new Form()
                        .param("title", "File test document 1")
                        .param("language", "eng")), JsonObject.class);
        String document1Id = json.getString("id");
        Assertions.assertNotNull(document1Id);
        
        // Add a file
        String file1Id;
        try (InputStream is = Resources.getResource("file/PIA00452.jpg").openStream()) {
            StreamDataBodyPart streamDataBodyPart = new StreamDataBodyPart("file", is, "PIA00452.jpg");
            try (FormDataMultiPart multiPart = new FormDataMultiPart()) {
                json = target()
                        .register(MultiPartFeature.class)
                        .path("/file").request()
                        .cookie(TokenBasedSecurityFilter.COOKIE_NAME, share1Token)
                        .put(Entity.entity(multiPart.field("id", document1Id).bodyPart(streamDataBodyPart),
                                MediaType.MULTIPART_FORM_DATA_TYPE), JsonObject.class);
                file1Id = json.getString("id");
            }
        }
        
        // Share this document
        json = target().path("/share").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, share1Token)
                .put(Entity.form(new Form()
                        .param("id", document1Id)
                        .param("name", "4 All")), JsonObject.class);
        String share1Id = json.getString("id");
        
        // Get the document anonymously
        json = target().path("/document/" + document1Id)
                .queryParam("share", share1Id)
                .request()
                .get(JsonObject.class);
        Assertions.assertEquals(document1Id, json.getString("id"));
        Assertions.assertEquals(3, json.getJsonArray("acls").size()); // 2 for the creator, 1 for the share

        // Get all comments from this document anonymously
        json = target().path("/comment/" + document1Id)
                .queryParam("share", share1Id)
                .request()
                .get(JsonObject.class);
        JsonArray comments = json.getJsonArray("comments");
        Assertions.assertEquals(0, comments.size());
        
        // Get all files from this document anonymously
        json = target().path("/file/list")
                .queryParam("id", document1Id)
                .queryParam("share", share1Id)
                .request()
                .get(JsonObject.class);
        JsonArray files = json.getJsonArray("files");
        Assertions.assertEquals(1, files.size());
        
        // Get the file data anonymously
        Response response = target().path("/file/" + file1Id + "/data")
                .queryParam("thumbnail", false)
                .queryParam("share", share1Id)
                .request()
                .get();
        InputStream is = (InputStream) response.getEntity();
        byte[] fileBytes = ByteStreams.toByteArray(is);
        Assertions.assertEquals(163510, fileBytes.length);
        
        // Cross-user share delete is DELIBERATELY not-found-style (400 DocumentNotFound),
        // NOT 403. Returning 403 would confirm to an unauthorized user that the share
        // (and its underlying document) exists — an existence-disclosure leak. Not-found
        // semantics keep the resource indistinguishable from one that never existed.
        // Do NOT "fix" this to 403.
        clientUtil.createUser("share2");
        String share2Token = clientUtil.login("share2");
        response = target().path("/share/" + share1Id).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, share2Token)
                .delete();
        Assertions.assertEquals(Status.BAD_REQUEST, Status.fromStatusCode(response.getStatus()));
        json = response.readEntity(JsonObject.class);
        Assertions.assertEquals("DocumentNotFound", json.getString("type"));
        
        // Deletes the share
        json = target().path("/share/" + share1Id).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, share1Token)
                .delete(JsonObject.class);
        Assertions.assertEquals("ok", json.getString("status"));

        // Deletes the share again
        response = target().path("/share/" + share1Id).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, share1Token)
                .delete();
        Assertions.assertEquals(Status.BAD_REQUEST, Status.fromStatusCode(response.getStatus()));
        json = response.readEntity(JsonObject.class);
        Assertions.assertEquals("ShareNotFound", json.getString("type"));

        // Deletes share1 and share 2
        String adminToken = adminToken();
        target().path("/user/share1")
                .queryParam("reassign_to_username", "admin").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, adminToken)
                .delete();
        target().path("/user/share2")
                .queryParam("reassign_to_username", "admin").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, adminToken)
                .delete();
    }

    /**
     * An anonymous visitor holding one link sees that link's entry and no other, while the user
     * entries stay as they were.
     */
    @Test
    public void testShareCallerSeesOnlyTheLinkUsed() {
        clientUtil.createUser("shareids_anon_owner");
        String ownerToken = clientUtil.login("shareids_anon_owner");
        String documentId = clientUtil.createDocument(ownerToken);
        String firstShareId = createShare(documentId, "First", ownerToken);
        String secondShareId = createShare(documentId, null, ownerToken);

        JsonObject json = getDocument(documentId, firstShareId, null);
        Assertions.assertEquals(Set.of(firstShareId), shareIds(json.getJsonArray("acls")));
        Assertions.assertEquals(3, json.getJsonArray("acls").size()); // 2 for the creator, 1 for the link used
        Assertions.assertFalse(json.getBoolean("writable"));

        json = getDocument(documentId, secondShareId, null);
        Assertions.assertEquals(Set.of(secondShareId), shareIds(json.getJsonArray("acls")));

        // WRITE reached through the link itself is not the caller's own right: it must not reveal the others.
        seedShareAcl(documentId, PermType.WRITE, firstShareId);
        json = getDocument(documentId, firstShareId, null);
        Assertions.assertTrue(json.getBoolean("writable"));
        Assertions.assertEquals(Set.of(firstShareId), shareIds(json.getJsonArray("acls")));

        deleteUsers("shareids_anon_owner");
    }

    /**
     * A signed-in reader without WRITE sees no share link, or only the one passed on the request.
     */
    @Test
    public void testReaderWithoutWriteSeesNoOtherShareIds() {
        clientUtil.createUser("shareids_read_owner");
        clientUtil.createUser("shareids_reader");
        String ownerToken = clientUtil.login("shareids_read_owner");
        String readerToken = clientUtil.login("shareids_reader");
        String documentId = clientUtil.createDocument(ownerToken);
        String firstShareId = createShare(documentId, "First", ownerToken);
        createShare(documentId, null, ownerToken);
        String foreignShareId = createShare(clientUtil.createDocument(ownerToken), null, ownerToken);
        grantAcl(documentId, "READ", "shareids_reader", "USER", ownerToken);

        JsonObject json = getDocument(documentId, null, readerToken);
        Assertions.assertEquals(Set.of(), shareIds(json.getJsonArray("acls")));
        Assertions.assertEquals(3, json.getJsonArray("acls").size()); // 2 for the creator, 1 for the reader

        json = getDocument(documentId, firstShareId, readerToken);
        Assertions.assertEquals(Set.of(firstShareId), shareIds(json.getJsonArray("acls")));

        // A link to another document, or a value that is no link at all, reveals nothing here.
        json = getDocument(documentId, foreignShareId, readerToken);
        Assertions.assertEquals(Set.of(), shareIds(json.getJsonArray("acls")));
        json = getDocument(documentId, "admin", readerToken);
        Assertions.assertEquals(Set.of(), shareIds(json.getJsonArray("acls")));

        deleteUsers("shareids_read_owner", "shareids_reader");
    }

    /**
     * Everyone who may edit the document as themselves keeps seeing every link, with or without
     * passing one of them on the request.
     */
    @Test
    public void testWritersSeeAllShareIds() {
        clientUtil.createGroup("shareids_editors");
        clientUtil.createUser("shareids_write_owner");
        clientUtil.createUser("shareids_writer");
        clientUtil.createUser("shareids_group_writer", "shareids_editors");
        String ownerToken = clientUtil.login("shareids_write_owner");
        String writerToken = clientUtil.login("shareids_writer");
        String groupWriterToken = clientUtil.login("shareids_group_writer");
        String documentId = clientUtil.createDocument(ownerToken);
        String firstShareId = createShare(documentId, "First", ownerToken);
        String secondShareId = createShare(documentId, null, ownerToken);
        grantAcl(documentId, "READ", "shareids_writer", "USER", ownerToken);
        grantAcl(documentId, "WRITE", "shareids_writer", "USER", ownerToken);
        grantAcl(documentId, "READ", "shareids_editors", "GROUP", ownerToken);
        grantAcl(documentId, "WRITE", "shareids_editors", "GROUP", ownerToken);

        Set<String> allShareIds = Set.of(firstShareId, secondShareId);
        for (String token : new String[] { ownerToken, writerToken, groupWriterToken, adminToken() }) {
            Assertions.assertEquals(allShareIds,
                    shareIds(getDocument(documentId, null, token).getJsonArray("acls")));
            Assertions.assertEquals(allShareIds,
                    shareIds(getDocument(documentId, firstShareId, token).getJsonArray("acls")));
        }

        deleteUsers("shareids_write_owner", "shareids_writer", "shareids_group_writer");
    }

    /**
     * A share entry held by a tag follows the same rule, judged on the tag it belongs to, both in the
     * tag's own ACL list and in the lists its documents inherit.
     */
    @Test
    public void testTagShareIdsNeedWriteOnTheTag() {
        clientUtil.createUser("shareids_tag_owner");
        clientUtil.createUser("shareids_tag_reader");
        String ownerToken = clientUtil.login("shareids_tag_owner");
        String readerToken = clientUtil.login("shareids_tag_reader");
        String tagId = target().path("/tag").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, ownerToken)
                .put(Entity.form(new Form()
                        .param("name", "ShareIdsTag")
                        .param("color", "#ff0000")), JsonObject.class)
                .getString("id");
        String documentId = target().path("/document").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, ownerToken)
                .put(Entity.form(new Form()
                        .param("title", "Tagged document")
                        .param("language", "eng")
                        .param("tags", tagId)), JsonObject.class)
                .getString("id");
        grantAcl(tagId, "READ", "shareids_tag_reader", "USER", ownerToken);

        // The API no longer attaches a link to a tag, but installs that did so earlier still hold the rows.
        String shareId = seedShare();
        seedShareAcl(tagId, PermType.READ, shareId);

        Assertions.assertEquals(Set.of(shareId), shareIds(getTag(tagId, ownerToken).getJsonArray("acls")));
        Assertions.assertEquals(Set.of(shareId),
                shareIds(getDocument(documentId, null, ownerToken).getJsonArray("inherited_acls")));

        Assertions.assertEquals(Set.of(), shareIds(getTag(tagId, readerToken).getJsonArray("acls")));
        JsonObject json = getDocument(documentId, null, readerToken);
        Assertions.assertEquals(Set.of(), shareIds(json.getJsonArray("inherited_acls")));
        Assertions.assertEquals(3, json.getJsonArray("inherited_acls").size()); // 2 for the creator, 1 for the reader
        Assertions.assertEquals(Set.of(shareId),
                shareIds(getDocument(documentId, shareId, readerToken).getJsonArray("inherited_acls")));

        // Editing the document is not enough: the link opens every document carrying the tag.
        grantAcl(documentId, "WRITE", "shareids_tag_reader", "USER", ownerToken);
        json = getDocument(documentId, null, readerToken);
        Assertions.assertTrue(json.getBoolean("writable"));
        Assertions.assertEquals(Set.of(), shareIds(json.getJsonArray("inherited_acls")));

        deleteUsers("shareids_tag_owner", "shareids_tag_reader");
    }

    /**
     * The document history names an unnamed link by its id, so it must follow the same rule.
     */
    @Test
    public void testDocumentHistoryHidesShareIdsFromReaders() {
        clientUtil.createUser("shareids_log_owner");
        clientUtil.createUser("shareids_log_reader");
        String ownerToken = clientUtil.login("shareids_log_owner");
        String readerToken = clientUtil.login("shareids_log_reader");
        String documentId = clientUtil.createDocument(ownerToken);
        String activeShareId = createShare(documentId, null, ownerToken);
        String revokedShareId = createShare(documentId, null, ownerToken);
        createShare(documentId, "Named link", ownerToken);
        target().path("/acl/" + documentId + "/READ/" + revokedShareId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, ownerToken)
                .delete(JsonObject.class);
        grantAcl(documentId, "READ", "shareids_log_reader", "USER", ownerToken);

        String ownerLogs = getDocumentLogs(documentId, ownerToken).toString();
        Assertions.assertTrue(ownerLogs.contains("READ granted to " + activeShareId), ownerLogs);
        Assertions.assertTrue(ownerLogs.contains("READ revoked from " + revokedShareId), ownerLogs);

        JsonObject readerJson = getDocumentLogs(documentId, readerToken);
        String readerLogs = readerJson.toString();
        Assertions.assertFalse(readerLogs.contains(activeShareId), readerLogs);
        Assertions.assertFalse(readerLogs.contains(revokedShareId), readerLogs);
        Assertions.assertTrue(readerLogs.contains("READ granted to a share link"), readerLogs);
        Assertions.assertTrue(readerLogs.contains("READ revoked from a share link"), readerLogs);
        Assertions.assertTrue(readerLogs.contains("READ granted to Named link"), readerLogs);
        Assertions.assertTrue(readerLogs.contains("READ granted to shareids_log_reader"), readerLogs);
        Assertions.assertEquals(getDocumentLogs(documentId, ownerToken).getInt("total"), readerJson.getInt("total"));

        // A search that does not say who is asking withholds the ids instead of revealing them.
        TransactionUtil.handle(() -> {
            AuditLogCriteria criteria = new AuditLogCriteria();
            criteria.setDocumentId(documentId);
            for (AuditLogDto log : new AuditLogDao().findPage(criteria, 100).getLogs()) {
                Assertions.assertFalse(log.getMessage().contains(activeShareId), log.getMessage());
            }
        });

        deleteUsers("shareids_log_owner", "shareids_log_reader");
    }

    private String createShare(String documentId, String name, String token) {
        Form form = new Form().param("id", documentId);
        if (name != null) {
            form.param("name", name);
        }
        return target().path("/share").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(form), JsonObject.class)
                .getString("id");
    }

    private JsonObject getDocument(String documentId, String shareId, String token) {
        var request = target().path("/document/" + documentId)
                .queryParam("share", shareId)
                .request();
        if (token != null) {
            request = request.cookie(TokenBasedSecurityFilter.COOKIE_NAME, token);
        }
        return request.get(JsonObject.class);
    }

    private JsonObject getTag(String tagId, String token) {
        return target().path("/tag/" + tagId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
    }

    private JsonObject getDocumentLogs(String documentId, String token) {
        return target().path("/auditlog").queryParam("document", documentId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
    }

    private void grantAcl(String sourceId, String perm, String targetName, String type, String token) {
        target().path("/acl").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form()
                        .param("source", sourceId)
                        .param("perm", perm)
                        .param("target", targetName)
                        .param("type", type)), JsonObject.class);
    }

    private static String seedShare() {
        String[] shareId = new String[1];
        TransactionUtil.handle(() -> shareId[0] = new ShareDao().create(new Share()));
        return shareId[0];
    }

    /**
     * Writes a share ACL the REST API does not offer, straight into the database this JVM shares with
     * the server.
     */
    private static void seedShareAcl(String sourceId, PermType perm, String shareId) {
        TransactionUtil.handle(() -> {
            Acl acl = new Acl();
            acl.setSourceId(sourceId);
            acl.setPerm(perm);
            acl.setType(AclType.USER);
            acl.setTargetId(shareId);
            new AclDao().create(acl, "admin");
        });
    }

    private static Set<String> shareIds(JsonArray acls) {
        Set<String> shareIds = new TreeSet<>();
        for (JsonObject acl : acls.getValuesAs(JsonObject.class)) {
            if ("SHARE".equals(acl.getString("type"))) {
                shareIds.add(acl.getString("id"));
            }
        }
        return shareIds;
    }

    private void deleteUsers(String... usernames) {
        String adminToken = adminToken();
        for (String username : usernames) {
            target().path("/user/" + username)
                    .queryParam("reassign_to_username", "admin").request()
                    .cookie(TokenBasedSecurityFilter.COOKIE_NAME, adminToken)
                    .delete();
        }
    }
}
