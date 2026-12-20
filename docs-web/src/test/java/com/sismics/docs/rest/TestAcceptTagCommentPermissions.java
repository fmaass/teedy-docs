package com.sismics.docs.rest;

import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Who finds a document through a tag name or a comment, and what the answer gives away.
 */
public class TestAcceptTagCommentPermissions extends TestAcceptIndexSearchBase {
    /**
     * Two users with the same words on their own documents see only their own, in the list and in the total.
     */
    @Test
    public void testUnreadableDocumentIsNeitherListedNorCounted() throws Exception {
        String first = newUser("accept_perm_first");
        String second = newUser("accept_perm_second");
        String stranger = newUser("accept_perm_stranger");

        String firstTagged = createDocument(first, "Mappe eins", createTag(first, "Seekarte"));
        String firstCommented = createDocument(first, "Mappe zwei");
        addComment(first, firstCommented, "Sturmwarnung");
        String secondTagged = createDocument(second, "Mappe drei", createTag(second, "Seekarte"));
        String secondCommented = createDocument(second, "Mappe vier");
        addComment(second, secondCommented, "Sturmwarnung");

        awaitResult(first, "Seekarte", firstTagged);
        awaitResult(first, "Sturmwarnung", firstCommented);
        awaitResult(second, "Seekarte", secondTagged);
        awaitResult(second, "Sturmwarnung", secondCommented);
        assertResult(first, "Seekarte", firstTagged);
        assertResult(first, "Sturmwarnung", firstCommented);
        assertResult(stranger, "Seekarte");
        assertResult(stranger, "Sturmwarnung");
    }

    /**
     * The reader can open the document but not one of its tags. All answers are recorded before the
     * document gets that tag and compared afterwards, when its owner already finds it by the tag.
     */
    @Test
    public void testUnreadableTagLeavesNoTraceInAnyAnswer() throws Exception {
        String owner = newUser("accept_perm_owner");
        String reader = newUser("accept_perm_reader");

        String openTagId = createTag(owner, "Querflöte");
        String hiddenTagId = createTag(owner, "Xylophonbau");
        String title = "Lagerbericht Nordhafen";
        String tagged = createDocument(owner, title, openTagId);
        String untagged = createDocument(owner, "Lagerbericht Südhafen");
        String similarTitle = createDocument(owner, "Xylographie Katalog");
        for (String sourceId : List.of(tagged, untagged, similarTitle, openTagId)) {
            grantRead(owner, sourceId, "accept_perm_reader");
        }
        addTextFile(owner, tagged, "probe.txt", "Das Marimbaphon steht im Keller.");

        awaitResult(reader, "Querflöte", tagged);
        awaitResult(reader, "Xylo", similarTitle);
        awaitCondition("the file content must be searchable with a highlight", () -> {
            JsonObject row = row(search(reader, "Marimbaphon"), tagged);
            return row != null && !row.isNull("highlight");
        });

        String hidden = "Xylophonbau";
        List<String> queries = new ArrayList<>(List.of(
                // The name alone, in every form that matches a name
                hidden, "xylophonbau", "Xylo", "Xylophonbua", "\"" + hidden + "\"", "Xylophon*",
                hidden + "~1", "(" + hidden + ")", "full:" + hidden, "simple:" + hidden,
                // Excluded
                "-" + hidden, "-Xylophon*", "-" + hidden + " -Walross", "-" + hidden + " | Walross"));
        // Combined with a word of the title, of a readable tag, and of the file
        for (String other : List.of("Lagerbericht", "Querflöte", "Marimbaphon", "Walross")) {
            queries.addAll(List.of(other + " " + hidden, hidden + " " + other, other + " | " + hidden,
                    other + " -" + hidden, "-" + other + " " + hidden, "-" + other + " | " + hidden,
                    "(" + other + " | " + hidden + ") -Walross"));
        }

        awaitAsyncQuiescence("background work before the first answers");
        Map<String, Map<String, Object>> before = new LinkedHashMap<>();
        for (String query : queries) {
            before.put(query, visibleParts(search(reader, query)));
        }

        saveDocument(owner, tagged, title, openTagId, hiddenTagId);
        awaitResult(owner, "Xylophonbau", tagged);

        for (String query : queries) {
            Assertions.assertEquals(before.get(query), visibleParts(search(reader, query)),
                    "the answer to [" + query + "] must not depend on a tag the caller cannot read");
        }
        assertResult(reader, "Xylophonbau");
        assertResult(reader, "Lagerbericht", tagged, untagged);
    }

    /**
     * Reading a tag of some name does not open another tag of the same name.
     */
    @Test
    public void testOwnTagOfTheSameNameDoesNotRevealTheUnreadableOne() throws Exception {
        String owner = newUser("accept_perm_same_a");
        String reader = newUser("accept_perm_same_b");
        String foreign = createDocument(owner, "Mappe fünf", createTag(owner, "Vibraphon"));
        grantRead(owner, foreign, "accept_perm_same_b");
        String own = createDocument(reader, "Mappe sechs", createTag(reader, "Vibraphon"));

        awaitResult(owner, "Vibraphon", foreign);
        awaitResult(reader, "Vibraphon", own);
        assertResult(reader, "Vibraphon", own);
        assertResult(reader, "Mappe Vibraphon");
    }

    /**
     * A synonym is as private as its tag: a reader of the document finds it by the synonym only while the tag
     * is readable.
     */
    @Test
    public void testSynonymOfAnUnreadableTagIsNotMatched() throws Exception {
        String owner = newUser("accept_perm_syn_a");
        String reader = newUser("accept_perm_syn_b");
        String tagId = createTag(owner, "Posaunenchor");
        assertStatus(200, target().path("/tag/" + tagId).request().cookie(COOKIE, owner)
                .post(Entity.form(new Form().param("name", "Posaunenchor").param("color", "#3399cc")
                        .param("synonyms", "Waldhorn"))));
        String documentId = createDocument(owner, "Mappe Bergfest", tagId);
        grantRead(owner, documentId, "accept_perm_syn_b");

        awaitResult(owner, "Waldhorn", documentId);
        assertResult(reader, "Waldhorn");
        assertResult(reader, "Bergfest -Waldhorn", documentId);

        String readerId = grantRead(owner, tagId, "accept_perm_syn_b");
        assertResult(reader, "Waldhorn", documentId);
        revokeRead(owner, tagId, readerId);
        assertResult(reader, "Waldhorn");
    }

    /**
     * Comments belong to the document: a reader who sees none of its tags still finds it by a comment.
     */
    @Test
    public void testCommentIsFoundWithoutAccessToTheTags() throws Exception {
        String owner = newUser("accept_perm_note_a");
        String reader = newUser("accept_perm_note_b");
        String documentId = createDocument(owner, "Mappe sieben", createTag(owner, "Paukenfell"));
        grantRead(owner, documentId, "accept_perm_note_b");
        addComment(owner, documentId, "Trommelstock");

        awaitResult(owner, "Paukenfell", documentId);
        awaitResult(reader, "Trommelstock", documentId);
        assertResult(reader, "Paukenfell");
    }

    /**
     * A grant to a user counts for the very next search, and so does its removal.
     */
    @Test
    public void testGrantAndRevocationForAUserApplyToTheNextSearch() throws Exception {
        String owner = newUser("accept_perm_grant_a");
        String reader = newUser("accept_perm_grant_b");
        String tagId = createTag(owner, "Drehorgel");
        String documentId = createDocument(owner, "Mappe Jahrmarkt", tagId);
        grantRead(owner, documentId, "accept_perm_grant_b");

        awaitResult(owner, "Drehorgel", documentId);
        assertResult(reader, "Drehorgel");

        String readerId = grantRead(owner, tagId, "accept_perm_grant_b");
        assertResult(reader, "Drehorgel", documentId);

        revokeRead(owner, tagId, readerId);
        assertResult(reader, "Drehorgel");
        assertResult(reader, "Jahrmarkt", documentId);
    }

    /**
     * The same through a group the reader belongs to.
     */
    @Test
    public void testGrantAndRevocationForAGroupApplyToTheNextSearch() throws Exception {
        clientUtil.createGroup("accept_perm_group");
        String owner = newUser("accept_perm_group_a");
        String member = newUser("accept_perm_group_b", "accept_perm_group");
        String outsider = newUser("accept_perm_group_c");
        String tagId = createTag(owner, "Cembalo");
        String documentId = createDocument(owner, "Mappe Konzertsaal", tagId);
        grantRead(owner, documentId, "accept_perm_group_b");
        grantRead(owner, documentId, "accept_perm_group_c");

        awaitResult(owner, "Cembalo", documentId);
        assertResult(member, "Cembalo");

        String groupId = grant(owner, tagId, "READ", "GROUP", "accept_perm_group");
        assertResult(member, "Cembalo", documentId);
        assertResult(outsider, "Cembalo");

        revokeRead(owner, tagId, groupId);
        assertResult(member, "Cembalo");
        assertResult(member, "Konzertsaal", documentId);
    }

    /**
     * An administrator finds the document of another user by a tag nobody shared.
     */
    @Test
    public void testAdministratorFindsByAnyTag() throws Exception {
        String owner = newUser("accept_perm_admin_a");
        String documentId = createDocument(owner, "Mappe acht", createTag(owner, "Glockenspiel"));

        awaitResult(adminToken(), "Glockenspiel", documentId);
    }

    /**
     * The whole answer, as JSON values and without any order, which is not part of the promise. Each row
     * keeps all its fields except {@code update_date}: the owner saves the document between the two answers.
     */
    private static Map<String, Object> visibleParts(JsonObject result) {
        Map<String, Object> documents = new HashMap<>();
        for (JsonValue value : result.getJsonArray("documents")) {
            Map<String, Object> fields = new HashMap<>(value.asJsonObject());
            fields.remove("update_date");
            fields.put("tags", new HashSet<>(value.asJsonObject().getJsonArray("tags")));
            documents.put(value.asJsonObject().getString("id"), fields);
        }
        return Map.of("total", result.getInt("total"), "documents", documents,
                "suggestions", new HashSet<>(result.getJsonArray("suggestions")));
    }
}
