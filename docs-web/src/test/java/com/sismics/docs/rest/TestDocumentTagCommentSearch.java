package com.sismics.docs.rest;

import com.sismics.docs.core.event.RebuildIndexAsyncEvent;
import com.sismics.docs.core.model.context.AppContext;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;

/**
 * Text search on tag names and comments together with the parts around it: the other filters of a query, an
 * index rebuild, and what is left in the index itself.
 */
public class TestDocumentTagCommentSearch extends TestAcceptIndexSearchBase {
    /** A match on a tag name is one condition of the query: the other filters still have to hold. */
    @Test
    public void aTagNameMatchIsNarrowedByTheOtherFilters() throws Exception {
        String token = newUser("tagname");
        String tagId = createTag(token, "Urkunde");
        String tagged = createDocument(token, "Ablage eins", tagId);
        String other = createDocument(token, "Ablage zwei", createTag(token, "Sonstiges"));
        awaitResult(token, "urkunde", tagged);
        assertResult(token, "ablage|urkunde", tagged, other);
        assertResult(token, "ablage|urkunde tag:Urkunde", tagged);
        assertResult(token, "urkunde !tag:Urkunde");
        assertResult(token, "urkunde title:zwei");
    }

    /**
     * Relevance order ranks the documents of the index, which knows no tag names. A document found only through a
     * tag still belongs to the result: after the documents whose own text matches.
     */
    @Test
    public void aDocumentFoundOnlyByATagNameIsRankedAfterTheTextMatches() throws Exception {
        String token = newUser("tagrank");
        String receiptTag = createTag(token, "Kassenbon");
        String deliveryTag = createTag(token, "Lieferschein");
        String north = createDatedDocument(token, "Kassenbon Nordfiliale", 1600000000000L, deliveryTag);
        String south = createDatedDocument(token, "Lieferschein Suedfiliale", 1700000000000L, receiptTag);
        awaitResult(token, "Nordfiliale", north);
        awaitResult(token, "Suedfiliale", south);

        // Opposite orders for the two words: neither the id nor the date order can pass both.
        Assertions.assertEquals(List.of(north, south), orderedIds(search(token, "Kassenbon")));
        Assertions.assertEquals(List.of(south, north), orderedIds(search(token, "Lieferschein")));
    }

    /**
     * A tag the caller cannot read neither finds a document nor moves one: the answer stays the one from before the
     * tag was added.
     */
    @Test
    public void anUnreadableTagNeitherFindsNorRanksADocument() throws Exception {
        String owner = newUser("tagrank_owner");
        String reader = newUser("tagrank_reader");
        String hiddenTag = createTag(owner, "Walzwerk");
        long date = 1600000000000L;
        String first = createDatedDocument(owner, "Walzwerk Bericht", date);
        String second = createDatedDocument(owner, "Walzwerk Bericht", date);
        String unrelated = createDatedDocument(owner, "Ablage", date);
        for (String documentId : List.of(first, second, unrelated)) {
            grantRead(owner, documentId, "tagrank_reader");
        }
        awaitResult(reader, "Walzwerk", first, second);
        List<String> before = orderedIds(search(reader, "Walzwerk"));

        // One document at a time carries the tag, so each pair differs only by it.
        for (String documentId : List.of(first, second, unrelated)) {
            String title = documentId.equals(unrelated) ? "Ablage" : "Walzwerk Bericht";
            saveDatedDocument(owner, documentId, title, date, hiddenTag);
            awaitAsyncQuiescence("the tagged document must be indexed again");
            // The owner reads the tag, so the tag finds the document for the owner.
            if (documentId.equals(unrelated)) {
                awaitResult(owner, "Walzwerk", first, second, unrelated);
            }
            Assertions.assertEquals(before, orderedIds(search(reader, "Walzwerk")),
                    "the unreadable tag on " + documentId + " must neither find nor rank a document");
            saveDatedDocument(owner, documentId, title, date);
            awaitAsyncQuiescence("the untagged document must be indexed again");
        }
    }

    private String createDatedDocument(String token, String title, long date, String... tagIds) {
        return target().path("/document").request().cookie(COOKIE, token)
                .put(Entity.form(datedForm(title, date, tagIds)), JsonObject.class).getString("id");
    }

    private void saveDatedDocument(String token, String documentId, String title, long date, String... tagIds) {
        Form form = datedForm(title, date, tagIds);
        if (tagIds.length == 0) {
            form.param("tags_reset", "true");
        }
        assertStatus(200, target().path("/document/" + documentId).request().cookie(COOKIE, token)
                .post(Entity.form(form)));
    }

    private static Form datedForm(String title, long date, String... tagIds) {
        Form form = new Form().param("title", title).param("language", "eng")
                .param("create_date", Long.toString(date));
        for (String tagId : tagIds) {
            form.param("tags", tagId);
        }
        return form;
    }

    private static List<String> orderedIds(JsonObject result) {
        return new ArrayList<>(ids(result));
    }

    /** An index rebuilt while the document was in the trash lacks it and its files; the restore adds both. */
    @Test
    public void aRestoreAfterARebuildReturnsTheDocumentAndItsFile() throws Exception {
        String token = newUser("trashsearch");
        String documentId = createDocument(token, "Papierkorbfall", createTag(token, "Steuerjahr"));
        addTextFile(token, documentId, "bescheid.txt", "Vorauszahlung");
        addComment(token, documentId, "Nachzahlung");
        awaitResult(token, "Nachzahlung", documentId);
        awaitResult(token, "Vorauszahlung", documentId);

        trash(token, documentId);
        AppContext.getInstance().getAsyncEventBus().post(new RebuildIndexAsyncEvent());
        awaitAsyncQuiescence("the rebuild must finish");
        restore(token, documentId);

        for (String word : new String[]{"Papierkorbfall", "Steuerjahr", "Nachzahlung", "Vorauszahlung"}) {
            awaitResult(token, word, documentId);
        }
    }

    /** After the storage clean-up, as after a permanent deletion, the index holds nothing of the document. */
    @Test
    public void permanentlyDeletedDocumentsLeaveTheIndex() throws Exception {
        String token = newUser("purgeuser");
        for (boolean cleanStorage : new boolean[]{true, false}) {
            String documentId = createDocument(token, "Altakte");
            String fileId = addTextFile(token, documentId, "altakte.txt", "Inhalt");
            addComment(token, documentId, "Aussonderung");
            awaitResult(token, "Aussonderung", documentId);
            awaitCondition("the file must be indexed", () -> countIndexEntries(fileId) == 1);

            trash(token, documentId);
            if (cleanStorage) {
                target().path("/app/batch/clean_storage").request().cookie(COOKIE, adminToken())
                        .post(Entity.form(new Form()), JsonObject.class);
            } else {
                assertStatus(200, target().path("/document/" + documentId + "/permanent").request()
                        .cookie(COOKIE, token).delete());
            }
            awaitCondition("nothing may be left, clean-up: " + cleanStorage,
                    () -> countIndexEntries(documentId) == 0 && countIndexEntries(fileId) == 0);
        }
    }

    /** The index itself: the search joins the database, which hides a leftover entry. */
    private static int countIndexEntries(String id) throws Exception {
        Object handler = AppContext.getInstance().getIndexingHandler();
        Method method = handler.getClass().getDeclaredMethod("countIndexedDocuments", String.class);
        method.setAccessible(true);
        return (int) method.invoke(handler, id);
    }
}
