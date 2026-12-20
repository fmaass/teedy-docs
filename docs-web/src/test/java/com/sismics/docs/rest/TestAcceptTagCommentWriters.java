package com.sismics.docs.rest;

import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.Date;
import java.util.HashSet;
import java.util.Set;

/**
 * Every way to change the tags of a document, a tag name or a comment reaches the search without a
 * reindex. Each "no longer found" follows a search that did find the document.
 */
public class TestAcceptTagCommentWriters extends TestAcceptIndexSearchBase {
    /**
     * A tag put on a saved document finds it, a tag taken off does not any more.
     */
    @Test
    public void testTagAddedToAndRemovedFromADocument() throws Exception {
        String token = newUser("accept_write_edit");
        String keptId = createTag(token, "Amboss");
        String changedId = createTag(token, "Blasebalg");
        String documentId = createDocument(token, "Ordner eins", keptId);
        awaitResult(token, "Amboss", documentId);

        saveDocument(token, documentId, "Ordner eins", keptId, changedId);
        awaitResult(token, "Blasebalg", documentId);

        saveDocument(token, documentId, "Ordner eins", keptId);
        awaitResult(token, "Blasebalg");
        assertResult(token, "Amboss", documentId);

        saveDocument(token, documentId, "Ordner eins");
        awaitResult(token, "Amboss");
    }

    /**
     * After a rename all documents of the tag follow, and those of another tag are not disturbed.
     */
    @Test
    public void testRenamedTag() throws Exception {
        String token = newUser("accept_write_rename");
        String tagId = createTag(token, "Dampfkessel");
        String otherId = createTag(token, "Eisenbahn");
        String first = createDocument(token, "Ordner zwei", tagId);
        String second = createDocument(token, "Ordner drei", tagId, otherId);
        awaitResult(token, "Dampfkessel", first, second);

        renameTag(token, tagId, "Windkraftwerk");
        awaitResult(token, "Windkraftwerk", first, second);
        awaitResult(token, "Dampfkessel");
        awaitResult(token, "Eisenbahn", second);
    }

    /**
     * After a merge every affected document is found by the name of the remaining tag, once each. The name of
     * the removed tag and its synonym live on as synonyms of the remaining one, so they find the same
     * documents. Taken off there, they find nothing any more.
     */
    @Test
    public void testMergedTags() throws Exception {
        String token = newUser("accept_write_merge");
        String targetId = createTag(token, "Ackerland");
        String sourceId = createTag(token, "Brachfeld");
        saveSynonyms(token, sourceId, "Brachfeld", "Stoppelacker");
        String otherId = createTag(token, "Mischwald");
        String onSource = createDocument(token, "Ordner zwanzig", sourceId);
        String onBoth = createDocument(token, "Ordner einundzwanzig", sourceId, targetId);
        String onTarget = createDocument(token, "Ordner zweiundzwanzig", targetId);
        createDocument(token, "Ordner dreiundzwanzig", otherId);
        awaitResult(token, "Ackerland", onBoth, onTarget);
        awaitResult(token, "Brachfeld", onSource, onBoth);

        assertStatus(200, merge(token, "false", "target", targetId, sourceId));

        awaitResult(token, "Ackerland", onSource, onBoth, onTarget);
        awaitResult(token, "Brachfeld", onSource, onBoth, onTarget);
        awaitResult(token, "Stoppelacker", onSource, onBoth, onTarget);

        saveSynonyms(token, targetId, "Ackerland", "");
        awaitResult(token, "Brachfeld");
        awaitResult(token, "Stoppelacker");
        awaitResult(token, "Ackerland", onSource, onBoth, onTarget);
    }

    /**
     * The preview of a merge and a refused one leave the search alone.
     */
    @Test
    public void testMergePreviewAndRefusal() throws Exception {
        String token = newUser("accept_write_premerge_a");
        String stranger = newUser("accept_write_premerge_b");
        String targetId = createTag(token, "Nordwind");
        String sourceId = createTag(token, "Suedstern");
        String documentId = createDocument(token, "Ordner vierundzwanzig", sourceId);
        awaitResult(token, "Suedstern", documentId);

        assertStatus(200, merge(token, "true", "target", targetId, sourceId));
        assertStatus(404, merge(stranger, "false", "target", targetId, sourceId));
        awaitAsyncQuiescence("background work after the preview and the refusal");
        assertResult(token, "Nordwind");
        assertResult(token, "Suedstern", documentId);
    }

    /**
     * Two tags are merged into a new one while a document that carries them is in the trash. The trash hides
     * it from all names, and after the restore it is found by the new one.
     */
    @Test
    public void testMergeIntoANewTagWhileInTheTrash() throws Exception {
        String token = newUser("accept_write_trashmerge");
        String firstId = createTag(token, "Fichtenholz");
        String secondId = createTag(token, "Kiefernbrett");
        String trashed = createDocument(token, "Ordner fuenfundzwanzig", firstId, secondId);
        String control = createDocument(token, "Ordner sechsundzwanzig", secondId);
        awaitResult(token, "Fichtenholz", trashed);
        trash(token, trashed);
        awaitResult(token, "Fichtenholz");

        assertStatus(200, merge(token, "false", "name", "Nadelbaum", firstId, secondId));
        awaitResult(token, "Nadelbaum", control);

        restore(token, trashed);
        awaitResult(token, "Nadelbaum", trashed, control);
        awaitResult(token, "Fichtenholz", trashed, control);
    }

    /**
     * A synonym finds the documents of its tag from the moment it is added until it is removed. Split off, it
     * is the name of a new tag that no document carries.
     */
    @Test
    public void testSynonymAddedRemovedAndSplitOff() throws Exception {
        String token = newUser("accept_write_synonym");
        String tagId = createTag(token, "Automobil");
        String documentId = createDocument(token, "Ordner siebenundzwanzig", tagId);
        awaitResult(token, "Automobil", documentId);
        assertResult(token, "Kraftwagen");

        saveSynonyms(token, tagId, "Automobil", "Kraftwagen", "Limousine");
        awaitResult(token, "Kraftwagen", documentId);
        awaitResult(token, "Limousine", documentId);

        saveSynonyms(token, tagId, "Automobil", "Limousine");
        awaitResult(token, "Kraftwagen");

        assertStatus(200, target().path("/tag/" + tagId + "/synonym/split").request().cookie(COOKIE, token)
                .post(Entity.form(new Form().param("name", "Limousine"))));
        awaitResult(token, "Limousine");
        awaitResult(token, "Automobil", documentId);
    }

    /**
     * A deleted tag does not find its documents any more; their other tags do.
     */
    @Test
    public void testDeletedTag() throws Exception {
        String token = newUser("accept_write_delete");
        String tagId = createTag(token, "Flaschenzug");
        String otherId = createTag(token, "Getreidemühle");
        String first = createDocument(token, "Ordner vier", tagId);
        String second = createDocument(token, "Ordner fünf", tagId, otherId);
        awaitResult(token, "Flaschenzug", first, second);

        deleteTag(token, tagId);
        awaitResult(token, "Flaschenzug");
        awaitResult(token, "Getreidemühle", second);
    }

    /**
     * Subtree deletion and the clean-up of unused tags only accept tags that no document carries, so the
     * document loses the tags first. Afterwards the deleted names find nothing and the used tag still does.
     */
    @Test
    public void testDeletedSubtreeAndUnusedTags() throws Exception {
        String token = newUser("accept_write_unused");
        String parentId = createTag(token, "Hammerwerk");
        String childId = createTag(token, "Jagdschloss", parentId);
        String unusedId = createTag(token, "Kupferstich");
        String usedId = createTag(token, "Lindenallee");
        String documentId = createDocument(token, "Ordner sechs", parentId, childId, unusedId, usedId);
        for (String name : new String[]{"Hammerwerk", "Jagdschloss", "Kupferstich", "Lindenallee"}) {
            awaitResult(token, name, documentId);
        }
        saveDocument(token, documentId, "Ordner sechs", usedId);

        JsonObject subtree = target().path("/tag/" + parentId + "/subtree").request().cookie(COOKIE, token)
                .delete(JsonObject.class);
        Assertions.assertEquals(Set.of(parentId, childId), tagIds(subtree), "deleted with the subtree");
        JsonObject unused = target().path("/tag/maintenance").request().cookie(COOKIE, token)
                .delete(JsonObject.class);
        Assertions.assertEquals(Set.of(unusedId), tagIds(unused), "deleted as unused");

        for (String name : new String[]{"Hammerwerk", "Jagdschloss", "Kupferstich"}) {
            awaitResult(token, name);
        }
        awaitResult(token, "Lindenallee", documentId);
    }

    /**
     * A new comment, its edit and its deletion, next to a second comment that stays.
     */
    @Test
    public void testCommentAddedEditedAndDeleted() throws Exception {
        String token = newUser("accept_write_comment");
        String documentId = createDocument(token, "Ordner sieben");
        addComment(token, documentId, "Morgennebel");
        String commentId = addComment(token, documentId, "Nachtfrost");
        awaitResult(token, "Morgennebel", documentId);
        awaitResult(token, "Nachtfrost", documentId);

        editComment(token, commentId, "Platzregen");
        awaitResult(token, "Platzregen", documentId);
        awaitResult(token, "Nachtfrost");

        deleteComment(token, commentId);
        awaitResult(token, "Platzregen");
        assertResult(token, "Morgennebel", documentId);
    }

    /**
     * While the document is in the trash, one tag is renamed and another one deleted. After the restore
     * only the current names and the comment count.
     */
    @Test
    public void testTrashAndRestore() throws Exception {
        String token = newUser("accept_write_trash");
        String renamedId = createTag(token, "Rosengarten");
        String deletedId = createTag(token, "Schneesturm");
        String documentId = createDocument(token, "Ordner acht", renamedId, deletedId);
        String control = createDocument(token, "Ordner neun", renamedId);
        addComment(token, documentId, "Tannenzapfen");
        awaitResult(token, "Rosengarten", documentId, control);
        awaitResult(token, "Schneesturm", documentId);
        awaitResult(token, "Tannenzapfen", documentId);

        trash(token, documentId);
        awaitResult(token, "Rosengarten", control);
        awaitResult(token, "Schneesturm");
        awaitResult(token, "Tannenzapfen");

        renameTag(token, renamedId, "Uferpromenade");
        deleteTag(token, deletedId);
        awaitResult(token, "Uferpromenade", control);

        restore(token, documentId);
        awaitResult(token, "Uferpromenade", documentId, control);
        awaitResult(token, "Tannenzapfen", documentId);
        awaitResult(token, "Rosengarten");
        awaitResult(token, "Schneesturm");
    }

    /**
     * A permanently deleted document is gone for its owner and for an administrator.
     */
    @Test
    public void testPermanentDeletion() throws Exception {
        String token = newUser("accept_write_purge");
        String tagId = createTag(token, "Vogelwarte");
        String documentId = createDocument(token, "Ordner zehn", tagId);
        String control = createDocument(token, "Ordner elf", tagId);
        addComment(token, documentId, "Wetterfahne");
        addComment(token, control, "Wetterfahne");
        awaitResult(token, "Vogelwarte", documentId, control);
        awaitResult(token, "Wetterfahne", documentId, control);

        trash(token, documentId);
        assertStatus(200, target().path("/document/" + documentId + "/permanent").request()
                .cookie(COOKIE, token).delete());
        String adminToken = adminToken();
        for (String word : new String[]{"Vogelwarte", "Wetterfahne"}) {
            awaitResult(token, word, control);
            awaitResult(adminToken, word, control);
        }
    }

    /**
     * The copy carries the tags of the original and is found by them.
     */
    @Test
    public void testDuplicatedDocument() throws Exception {
        String token = newUser("accept_write_copy");
        String documentId = createDocument(token, "Ordner zwölf", createTag(token, "Zeppelin"));
        String copyId = target().path("/document/" + documentId + "/duplicate").request().cookie(COOKIE, token)
                .post(Entity.form(new Form()), JsonObject.class).getString("id");

        awaitResult(token, "Zeppelin", documentId, copyId);
    }

    /**
     * The reduction removes the parent tag, because the document also carries the sub-tag.
     */
    @Test
    public void testReducedParentTag() throws Exception {
        String token = newUser("accept_write_reduce");
        String parentId = createTag(token, "Oberleitung");
        String childId = createTag(token, "Umspannwerk", parentId);
        String documentId = createDocument(token, "Ordner dreizehn", parentId, childId);
        awaitResult(token, "Oberleitung", documentId);
        awaitResult(token, "Umspannwerk", documentId);

        JsonObject report = target().path("/tag/reduce").request().cookie(COOKIE, token)
                .post(Entity.form(new Form().param("dryRun", "false").param("documents", documentId)),
                        JsonObject.class);
        Assertions.assertEquals(1, report.getInt("count"), "the parent tag is removed");

        awaitResult(token, "Oberleitung");
        awaitResult(token, "Umspannwerk", documentId);
    }

    /**
     * A tag set by an auto-tagging rule. The rule is created after the upload and applied by processing the
     * file once more, because an upload also saves the document, and that save would hide a missing update.
     */
    @Test
    public void testTagSetByAnAutoTaggingRule() throws Exception {
        String token = adminToken();
        String tagId = createTag(token, "Ingwerwurzel");
        String documentId = createDocument(token, "Ordner vierzehn");
        String fileId = addTextFile(token, documentId, "accept_write_rule.txt", "Kardamomkapsel");
        awaitResult(token, "Kardamomkapsel", documentId);
        awaitAsyncQuiescence("background work after the upload");

        String ruleId = target().path("/tagmatchrule").request().cookie(COOKIE, token)
                .put(Entity.form(new Form().param("tag_id", tagId).param("rule_type", "FILENAME_REGEX")
                        .param("pattern", "accept_write_rule").param("order", "0").param("enabled", "true")),
                        JsonObject.class)
                .getString("id");
        try {
            assertStatus(200, target().path("/file/" + fileId + "/process").request().cookie(COOKIE, token)
                    .post(Entity.form(new Form())));
            awaitCondition("the rule must have set the tag", () -> tagIds(target().path("/document/" + documentId)
                    .request().cookie(COOKIE, token).get(JsonObject.class)).contains(tagId));

            awaitResult(token, "Ingwerwurzel", documentId);
        } finally {
            target().path("/tagmatchrule/" + ruleId).request().cookie(COOKIE, token).delete();
        }
    }

    /**
     * One workflow step adds a tag and removes another.
     */
    @Test
    public void testTagsChangedByAWorkflowStep() throws Exception {
        String token = adminToken();
        String addedId = createTag(token, "Yachthafen");
        String removedId = createTag(token, "Quellwasser");
        String documentId = createDocument(token, "Ordner fünfzehn", removedId);
        awaitResult(token, "Quellwasser", documentId);

        String steps = "[{\"type\":\"VALIDATE\",\"transitions\":[{\"name\":\"VALIDATED\",\"actions\":["
                + "{\"type\":\"ADD_TAG\",\"tag\":\"" + addedId + "\"},"
                + "{\"type\":\"REMOVE_TAG\",\"tag\":\"" + removedId + "\"}]}],"
                + "\"target\":{\"name\":\"administrators\",\"type\":\"GROUP\"},\"name\":\"Pruefen\"}]";
        String modelId = target().path("/routemodel").request().cookie(COOKIE, token)
                .put(Entity.form(new Form().param("name", "accept_write_flow").param("steps", steps)),
                        JsonObject.class)
                .getString("id");
        assertStatus(200, target().path("/route/start").request().cookie(COOKIE, token)
                .post(Entity.form(new Form().param("documentId", documentId).param("routeModelId", modelId))));
        assertStatus(200, target().path("/route/validate").request().cookie(COOKIE, token)
                .post(Entity.form(new Form().param("documentId", documentId).param("transition", "VALIDATED"))));

        awaitResult(token, "Yachthafen", documentId);
        awaitResult(token, "Quellwasser");
    }

    /**
     * A deleted user's comments disappear with the user; other comments on the document stay.
     */
    @Test
    public void testCommentsOfADeletedUser() throws Exception {
        String owner = newUser("accept_write_stays");
        String leaver = newUser("accept_write_leaves");
        String documentId = createDocument(owner, "Ordner sechzehn");
        grantRead(owner, documentId, "accept_write_leaves");
        addComment(leaver, documentId, "Orchideenhaus");
        addComment(owner, documentId, "Apfelbaum");
        awaitResult(owner, "Orchideenhaus", documentId);
        awaitResult(owner, "Apfelbaum", documentId);

        assertStatus(200, target().path("/user/accept_write_leaves").request().cookie(COOKIE, adminToken())
                .delete());
        awaitResult(owner, "Orchideenhaus");
        awaitResult(owner, "Apfelbaum", documentId);
    }

    /**
     * The storage clean-up deletes tags whose creator no longer exists. Deleting a user over the API hands
     * such tags to somebody else, so the state left behind by older data is set in the database.
     */
    @Test
    public void testTagDeletedByTheStorageCleanUp() throws Exception {
        String owner = newUser("accept_write_clean_a");
        String creator = newUser("accept_write_clean_b");
        String orphanId = createTag(creator, "Pflaumenmus");
        grantRead(creator, orphanId, "accept_write_clean_a");
        String keptId = createTag(owner, "Dattelpalme");
        String documentId = createDocument(owner, "Ordner siebzehn", orphanId, keptId);
        awaitResult(owner, "Pflaumenmus", documentId);
        awaitResult(owner, "Dattelpalme", documentId);

        TransactionUtil.handle(() -> {
            int updated = ThreadLocalContext.get().getEntityManager()
                    .createNativeQuery("update T_USER set USE_DELETEDATE_D = :now where USE_USERNAME_C = :name")
                    .setParameter("now", new Date()).setParameter("name", "accept_write_clean_b")
                    .executeUpdate();
            Assertions.assertEquals(1, updated);
        });
        String adminToken = adminToken();
        assertStatus(200, target().path("/app/batch/clean_storage").request().cookie(COOKIE, adminToken)
                .post(Entity.form(new Form())));

        awaitResult(owner, "Pflaumenmus");
        awaitResult(adminToken, "Pflaumenmus");
        awaitResult(owner, "Dattelpalme", documentId);
    }

    /**
     * The manual reindex reads the database again. The tag name and the comment are changed there directly,
     * which no writer sees, so only a rebuild can make the new words searchable.
     */
    @Test
    public void testManualReindex() throws Exception {
        String token = newUser("accept_write_reindex");
        String adminToken = adminToken();
        String tagId = createTag(token, "Nussknacker");
        String tagged = createDocument(token, "Ordner achtzehn", tagId);
        String commented = createDocument(token, "Ordner neunzehn");
        String commentId = addComment(token, commented, "Teekessel");
        awaitResult(token, "Nussknacker", tagged);
        awaitResult(token, "Teekessel", commented);
        awaitAsyncQuiescence("background work before the change in the database");

        changeInDatabase("update T_TAG set TAG_NAME_C = :value where TAG_ID_C = :id", tagId, "Zuckerdose");
        changeInDatabase("update T_COMMENT set COM_CONTENT_C = :value where COM_ID_C = :id", commentId,
                "Vogelkäfig");
        Response response = target().path("/app/batch/reindex").request().cookie(COOKIE, adminToken)
                .post(Entity.form(new Form()));
        Assertions.assertEquals(200, response.getStatus());
        Assertions.assertEquals("ok", response.readEntity(JsonObject.class).getString("status"));

        awaitResult(token, "Zuckerdose", tagged);
        awaitResult(token, "Vogelkäfig", commented);
        awaitResult(token, "Nussknacker");
        awaitResult(token, "Teekessel");
        awaitResult(token, "Ordner", tagged, commented);
    }

    /** Saves the tag under its name with exactly these synonyms; one empty synonym removes all. */
    private void saveSynonyms(String token, String tagId, String name, String... synonyms) {
        Form form = new Form().param("name", name).param("color", "#3399cc");
        for (String synonym : synonyms) {
            form.param("synonyms", synonym);
        }
        assertStatus(200, target().path("/tag/" + tagId).request().cookie(COOKIE, token).post(Entity.form(form)));
    }

    /** Merges the sources into the tag given by {@code target} (its id) or by {@code name} (a new tag). */
    private Response merge(String token, String dryRun, String parameter, String value, String... sourceIds) {
        Form form = new Form().param("dryRun", dryRun).param(parameter, value);
        for (String sourceId : sourceIds) {
            form.param("source", sourceId);
        }
        return target().path("/tag/merge").request().cookie(COOKIE, token).post(Entity.form(form));
    }

    private static void changeInDatabase(String statement, String id, String value) {
        TransactionUtil.handle(() -> Assertions.assertEquals(1, ThreadLocalContext.get().getEntityManager()
                .createNativeQuery(statement).setParameter("id", id).setParameter("value", value)
                .executeUpdate()));
    }

    /** The ids in the {@code tags} array of a document or of a deletion report. */
    private static Set<String> tagIds(JsonObject json) {
        Set<String> ids = new HashSet<>();
        for (JsonValue tag : json.getJsonArray("tags")) {
            ids.add(tag.asJsonObject().getString("id"));
        }
        return ids;
    }
}
