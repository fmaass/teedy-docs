package com.sismics.docs.rest;

import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Which documents a text query finds through a tag name or a comment, and what the answer carries.
 */
public class TestAcceptTagCommentSearch extends TestAcceptIndexSearchBase {
    /**
     * Every document that carries the tag is found, and no other one.
     */
    @Test
    public void testTagNameFindsEveryDocumentCarryingIt() throws Exception {
        String token = newUser("accept_search_tag");
        String tagId = createTag(token, "Urkunde");
        String otherTagId = createTag(token, "Fahrplan");
        String first = createDocument(token, "Erstes Blatt", tagId);
        String second = createDocument(token, "Zweites Blatt", tagId, otherTagId);
        createDocument(token, "Drittes Blatt", otherTagId);
        createDocument(token, "Viertes Blatt");

        awaitResult(token, "Urkunde", first, second);
    }

    /**
     * Case, a beginning of the word and a near spelling, with the three spellings of the description.
     */
    @Test
    public void testTagNameMatchesCasePrefixAndNearSpelling() throws Exception {
        String token = newUser("accept_search_match");
        String tagId = createTag(token, "Urkunde");
        String tagged = createDocument(token, "Amtliches Blatt", tagId);
        createDocument(token, "Sonstiges Blatt");

        awaitResult(token, "urkunde", tagged);
        awaitResult(token, "Urkun", tagged);
        awaitResult(token, "Urkumde", tagged);
    }

    /**
     * The author, the owner and a reader who wrote nothing all find the document by the comment.
     */
    @Test
    public void testCommentWordsFindTheDocumentForEveryReader() throws Exception {
        String owner = newUser("accept_search_owner");
        String author = newUser("accept_search_author");
        String reader = newUser("accept_search_reader");
        String commented = createDocument(owner, "Blatt mit Notiz");
        String silent = createDocument(owner, "Blatt ohne Notiz");
        for (String documentId : List.of(commented, silent)) {
            grantRead(owner, documentId, "accept_search_author");
            grantRead(owner, documentId, "accept_search_reader");
        }
        addComment(author, commented, "Bitte den Dachgiebel noch einmal vermessen");

        for (String token : List.of(owner, author, reader)) {
            awaitResult(token, "Dachgiebel", commented);
            awaitResult(token, "giebel vermessen");
            awaitResult(token, "vermessen dachgiebel", commented);
            awaitResult(token, "Dachgie", commented);
            awaitResult(token, "Dachgiebul", commented);
        }
    }

    /**
     * The longest comment that is accepted is searchable up to its last word.
     */
    @Test
    public void testLongestCommentIsSearchableToItsEnd() throws Exception {
        String token = newUser("accept_search_long");
        String documentId = createDocument(token, "Blatt mit langer Notiz");
        String lastWord = " Schlussstein";
        String content = "ab ".repeat(2000).substring(0, 4000 - lastWord.length()) + lastWord;
        Assertions.assertEquals(4000, content.length());
        addComment(token, documentId, content);

        awaitResult(token, "Schlussstein", documentId);
    }

    /**
     * The same text as a title, as a tag name and as a comment: whatever a query does with the title,
     * it does with the other two. The title is today's behaviour and serves as the reference.
     */
    @Test
    public void testTagNameAndCommentMatchExactlyLikeTheTitle() throws Exception {
        String token = newUser("accept_search_like");
        String text = "Kranich-Mosaik-Öltank";
        String titled = createDocument(token, text);
        String tagged = createDocument(token, "Blatt eins", createTag(token, text));
        String commented = createDocument(token, "Blatt zwei");
        addComment(token, commented, text);
        Set<String> all = Set.of(titled, tagged, commented);

        // Both kinds are searchable before the forms are compared, so a missing document below is
        // a difference in matching and not a pending update.
        awaitResult(token, "Kranich", titled, tagged, commented);

        List<String> matching = List.of("KRANICH", "mosaik", "öltank", "ÖLTANK", "Ölta", "Krani",
                "Kranixh", "Mosaik Kranich", "kranich mosaik ölt", "\"Kranich Mosaik\"", "Mosa*",
                "Mosaki~2", "Kranich + Öltank", "Kranich | Walross", "(Walross | Mosaik) Kranich",
                "Kranich -Walross");
        List<String> notMatching = List.of("Walross", "Kranich Walross", "Mosa Walross", "xranich",
                "\"Mosaik Kranich\"", "Kranich -Mosaik", "Walr*", "ranich");
        for (String query : matching) {
            JsonObject result = search(token, query);
            Assertions.assertNotNull(row(result, titled), "reference: the title matches [" + query + "]");
            Assertions.assertEquals(all, ids(result), "[" + query + "] matches the title, so also the others");
        }
        for (String query : notMatching) {
            JsonObject result = search(token, query);
            Assertions.assertNull(row(result, titled), "reference: the title does not match [" + query + "]");
            Assertions.assertEquals(Set.of(), ids(result), "[" + query + "] does not match the title, so none");
        }
    }

    /**
     * Plain words, the two prefixes inside the query, and the two separate parameters, on both methods.
     */
    @Test
    public void testEveryTextParameterSearchesTagNamesAndComments() throws Exception {
        String token = newUser("accept_search_param");
        String tagged = createDocument(token, "Blatt drei", createTag(token, "Windrose"));
        String commented = createDocument(token, "Blatt vier");
        addComment(token, commented, "Pegelstand prüfen");

        for (String[] wordAndDocument : new String[][]{{"Windrose", tagged}, {"Pegelstand", commented}}) {
            String word = wordAndDocument[0];
            String documentId = wordAndDocument[1];
            awaitResultBy(token, "search", word, documentId);
            awaitResultBy(token, "search", "full:" + word, documentId);
            awaitResultBy(token, "search", "simple:" + word, documentId);
            awaitResultBy(token, "search[full]", word, documentId);
            awaitResultBy(token, "search[simple]", word, documentId);

            for (String[] parameter : new String[][]{{"search", word}, {"search", "full:" + word},
                    {"search", "simple:" + word}, {"search[full]", word}, {"search[simple]", word}}) {
                JsonObject result = target().path("/document/list").queryParam(parameter[0], parameter[1])
                        .request().cookie(COOKIE, token).get(JsonObject.class);
                Assertions.assertEquals(Set.of(documentId), ids(result),
                        "GET " + parameter[0] + "=" + parameter[1]);
                Assertions.assertEquals(1, result.getInt("total"));
            }
        }
    }

    /**
     * The filters keep their meaning: they do not look at comments, at titles or at tag names respectively.
     */
    @Test
    public void testFiltersWorkAsBefore() throws Exception {
        String token = newUser("accept_search_filter");
        String tagged = createDocument(token, "Blatt fünf", createTag(token, "Leuchtturm"));
        String titled = createDocument(token, "Leuchtturm bei Nacht");
        String commented = createDocument(token, "Blatt sechs");
        addComment(token, commented, "Leuchtturm");

        awaitResult(token, "title:Leuchtturm", titled);
        awaitResult(token, "tag:Leuchtturm", tagged);
        awaitResult(token, "!tag:Leuchtturm", titled, commented);
    }

    /**
     * All words have to match in one place. A document with both words in the title shows that the query
     * itself can match.
     */
    @Test
    public void testWordsSpreadOverTitleAndTagOrCommentDoNotMatch() throws Exception {
        String token = newUser("accept_search_spread");
        String spreadTag = createDocument(token, "Rechnungsbuch", createTag(token, "Telegraf"));
        String spreadComment = createDocument(token, "Rechnungsbuch");
        addComment(token, spreadComment, "Telegraf");
        String together = createDocument(token, "Rechnungsbuch Telegraf");

        awaitResult(token, "Rechnungsbuch", spreadTag, spreadComment, together);
        awaitResult(token, "Telegraf", spreadTag, spreadComment, together);
        assertResult(token, "Rechnungsbuch Telegraf", together);
        assertResult(token, "Telegraf Rechnungsbuch", together);
    }

    /**
     * A parent's name stands for the documents that carry the parent itself.
     */
    @Test
    public void testParentTagNameDoesNotFindDocumentsOfASubTag() throws Exception {
        String token = newUser("accept_search_parent");
        String parentId = createTag(token, "Gebirgskette");
        String childId = createTag(token, "Talsohle", parentId);
        String onChild = createDocument(token, "Blatt sieben", childId);
        String onParent = createDocument(token, "Blatt acht", parentId);

        awaitResult(token, "Talsohle", onChild);
        awaitResult(token, "Gebirgskette", onParent);
    }

    /**
     * A match through a tag name or a comment has no highlight, even if the document has a file. The
     * highlight of a word in the file stays.
     */
    @Test
    public void testHighlightComesOnlyFromFileContent() throws Exception {
        String token = newUser("accept_search_light");
        String documentId = createDocument(token, "Blatt neun", createTag(token, "Feldspat"));
        addComment(token, documentId, "Glimmerschiefer");
        addTextFile(token, documentId, "probe.txt", "Der Basalt liegt unter dem Sandstein.");

        awaitCondition("the file content must be searchable with a highlight", () -> {
            JsonObject row = row(search(token, "Basalt"), documentId);
            return row != null && !row.isNull("highlight") && row.getString("highlight").contains("Basalt");
        });
        for (String word : List.of("Feldspat", "Glimmerschiefer")) {
            awaitResult(token, word, documentId);
            JsonObject row = row(search(token, word), documentId);
            Assertions.assertEquals(JsonValue.NULL, row.get("highlight"), "highlight of a match on " + word);
        }
    }

    /**
     * Tag names and comments are found but never offered as a suggestion; titles still are.
     */
    @Test
    public void testSuggestionsComeOnlyFromTitles() throws Exception {
        String token = newUser("accept_search_hint");
        String titled = createDocument(token, "Fagottspiel");
        String tagged = createDocument(token, "Blatt zehn", createTag(token, "Fagottklang"));
        String commented = createDocument(token, "Blatt elf");
        addComment(token, commented, "Fagottnoten");

        awaitResult(token, "Fagott", titled, tagged, commented);
        // The spelling of a suggestion is free, so upper and lower case are the same here.
        String suggestions = String.join("|", suggestions(search(token, "Fagott"))).toLowerCase(Locale.ROOT);
        Assertions.assertTrue(suggestions.contains("fagottspiel"), "title word suggested: " + suggestions);
        Assertions.assertFalse(suggestions.contains("fagottklang"), "tag name suggested: " + suggestions);
        Assertions.assertFalse(suggestions.contains("fagottnoten"), "comment word suggested: " + suggestions);
    }

    /**
     * A query without a match is a normal, empty answer.
     */
    @Test
    public void testQueryWithoutMatchIsEmpty() {
        String token = newUser("accept_search_none");
        createDocument(token, "Blatt zwölf", createTag(token, "Hafenmole"));

        Response response = target().path("/document/list").queryParam("search", "Quarzuhrwerk")
                .request().cookie(COOKIE, token).get();
        Assertions.assertEquals(200, response.getStatus());
        JsonObject result = response.readEntity(JsonObject.class);
        Assertions.assertEquals(0, result.getInt("total"));
        Assertions.assertEquals(0, result.getJsonArray("documents").size());
    }

    /**
     * An empty or blank search is no text query and lists everything the caller can read.
     */
    @Test
    public void testBlankSearchListsDocuments() {
        String token = newUser("accept_search_blank");
        String tagged = createDocument(token, "Blatt dreizehn", createTag(token, "Bootssteg"));
        String commented = createDocument(token, "Blatt vierzehn");
        addComment(token, commented, "Ankerwinde");
        String plain = createDocument(token, "Blatt fünfzehn");

        assertResult(token, "", tagged, commented, plain);
        assertResult(token, " ", tagged, commented, plain);
        assertResult(token, "   ", tagged, commented, plain);
    }
}
