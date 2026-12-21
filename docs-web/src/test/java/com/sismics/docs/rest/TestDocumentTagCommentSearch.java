package com.sismics.docs.rest;

import com.sismics.docs.core.event.RebuildIndexAsyncEvent;
import com.sismics.docs.core.model.context.AppContext;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Method;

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
