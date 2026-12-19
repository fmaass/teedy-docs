package com.sismics.docs.rest;

import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

/**
 * DELETE /file/:id with and without {@code keepLastVersion}: the version history must never remove the last
 * live version of a file, while a call without the parameter keeps deleting whatever it names.
 */
public class TestFileVersionDelete extends BaseJerseyTest {

    @Test
    public void refusesTheLastRemainingVersion() throws Exception {
        String token = login("ver_del_last");
        String documentId = clientUtil.createDocument(token);
        String v0 = clientUtil.addFileToDocument(FILE_DOCUMENT_TXT, token, documentId);
        String v1 = clientUtil.addFileToDocumentReplacing(FILE_DOCUMENT_TXT, token, documentId, v0);
        assertOk(delete(token, v0, "true"));
        long quota = storageCurrent(token);

        assertLastVersionRefused(delete(token, v1, "true"));

        Assertions.assertEquals(List.of(v1), listFiles(token, documentId), "the refused version must stay live");
        Assertions.assertEquals(quota, storageCurrent(token), "a refused deletion must not reclaim any quota");
    }

    @Test
    public void refusesAFileThatNeverHadASecondVersion() throws Exception {
        String token = login("ver_del_single");
        String documentId = clientUtil.createDocument(token);
        String fileId = clientUtil.addFileToDocument(FILE_DOCUMENT_TXT, token, documentId);

        assertLastVersionRefused(delete(token, fileId, "true"));

        Assertions.assertEquals(List.of(fileId), listFiles(token, documentId));
    }

    @Test
    public void deletesAnOlderVersion() throws Exception {
        String token = login("ver_del_older");
        String documentId = clientUtil.createDocument(token);
        String v0 = clientUtil.addFileToDocument(FILE_DOCUMENT_TXT, token, documentId);
        String v1 = clientUtil.addFileToDocumentReplacing(FILE_DOCUMENT_TXT, token, documentId, v0);

        assertOk(delete(token, v0, "true"));

        Assertions.assertEquals(List.of(v1), listVersions(token, v1));
        Assertions.assertEquals(List.of(v1), listFiles(token, documentId));
    }

    @Test
    public void deletesTheLatestVersionAndServesThePriorOne() throws Exception {
        String token = login("ver_del_latest");
        String documentId = clientUtil.createDocument(token);
        String v0 = clientUtil.addFileToDocument(FILE_DOCUMENT_TXT, token, documentId);
        String v1 = clientUtil.addFileToDocumentReplacing(FILE_DOCUMENT_TXT, token, documentId, v0);

        assertOk(delete(token, v1, "true"));

        Assertions.assertEquals(List.of(v0), listVersions(token, v0));
        Assertions.assertEquals(List.of(v0), listFiles(token, documentId));
    }

    @Test
    public void withoutTheParameterTheWholeFileCanStillBeDeleted() throws Exception {
        String token = login("ver_del_whole");
        String documentId = clientUtil.createDocument(token);
        String single = clientUtil.addFileToDocument(FILE_DOCUMENT_TXT, token, documentId);
        String v0 = clientUtil.addFileToDocument(FILE_DOCUMENT_TXT, token, documentId);
        String v1 = clientUtil.addFileToDocumentReplacing(FILE_DOCUMENT_TXT, token, documentId, v0);

        assertOk(delete(token, single, null));
        assertOk(delete(token, v1, null));
        Assertions.assertEquals(List.of(v0), listFiles(token, documentId));
        assertOk(delete(token, v0, "false"));

        Assertions.assertEquals(List.of(), listFiles(token, documentId));
        Assertions.assertEquals(0L, storageCurrent(token), "deleting every version must reclaim the whole quota");
    }

    /** Two editors of one two-version file each delete a different version at the same time. */
    @Test
    public void concurrentDeletionsOfBothVersionsLeaveOne() throws Exception {
        String token = login("ver_del_race");
        String documentId = clientUtil.createDocument(token);
        String v0 = clientUtil.addFileToDocument(FILE_DOCUMENT_TXT, token, documentId);
        String v1 = clientUtil.addFileToDocumentReplacing(FILE_DOCUMENT_TXT, token, documentId, v0);

        CountDownLatch start = new CountDownLatch(1);
        ExecutorService executor = Executors.newFixedThreadPool(2);
        try {
            Future<Integer> first = executor.submit(() -> deleteAfter(start, token, v0));
            Future<Integer> second = executor.submit(() -> deleteAfter(start, token, v1));
            start.countDown();
            List<Integer> statuses = List.of(first.get(60, TimeUnit.SECONDS), second.get(60, TimeUnit.SECONDS))
                    .stream().sorted().toList();

            Assertions.assertEquals(List.of(200, 400), statuses, "exactly one of the two deletions must be refused");
        } finally {
            executor.shutdownNow();
        }
        Assertions.assertEquals(1, listFiles(token, documentId).size(), "one live version must remain");
    }

    private int deleteAfter(CountDownLatch start, String token, String fileId) throws Exception {
        start.await(30, TimeUnit.SECONDS);
        try (Response response = delete(token, fileId, "true")) {
            return response.getStatus();
        }
    }

    private String login(String username) {
        clientUtil.createUser(username);
        return clientUtil.login(username);
    }

    private Response delete(String token, String fileId, String keepLastVersion) {
        WebTarget target = target().path("/file/" + fileId);
        if (keepLastVersion != null) {
            target = target.queryParam("keepLastVersion", keepLastVersion);
        }
        return target.request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).delete();
    }

    private static void assertOk(Response response) {
        Assertions.assertEquals(200, response.getStatus());
        Assertions.assertEquals("ok", response.readEntity(JsonObject.class).getString("status"));
    }

    private static void assertLastVersionRefused(Response response) {
        Assertions.assertEquals(400, response.getStatus());
        Assertions.assertEquals("LastVersion", response.readEntity(JsonObject.class).getString("type"));
    }

    private List<String> listFiles(String token, String documentId) {
        return ids(target().path("/file/list").queryParam("id", documentId), token);
    }

    private List<String> listVersions(String token, String fileId) {
        return ids(target().path("/file/" + fileId + "/versions"), token);
    }

    private static List<String> ids(WebTarget target, String token) {
        JsonArray files = target.request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class)
                .getJsonArray("files");
        return files.getValuesAs(JsonObject.class).stream().map(file -> file.getString("id")).toList();
    }

    private long storageCurrent(String token) {
        return target().path("/user").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class)
                .getJsonNumber("storage_current").longValue();
    }
}
