package com.sismics.docs.rest;

import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonObject;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * Facet counts take a tag as the search does: the tag and everything below it.
 *
 * <p>Each test has its own user, who sees only the tags and documents of that test, so whole answers
 * are compared and an entry too many is noticed as well as a wrong number.</p>
 */
public class TestAcceptFacetSubtreeScope extends TestAcceptFacetSupport {
    /**
     * Root has the children Mid, Side and Vacant; Leaf is below Mid. Other and Free stand alone.
     * Vacant is on no document.
     *
     * <pre>
     * 1: Root Other      2: Leaf Other     3: Mid Leaf Side   4: Other
     * 5: Side Free       6: Root Side Other                   7: Free
     * </pre>
     */
    private Tree libraryTree(String token, String prefix) {
        Tree tree = new Tree(prefix);
        tag(token, tree, "Root", null);
        tag(token, tree, "Mid", "Root");
        tag(token, tree, "Leaf", "Mid");
        tag(token, tree, "Side", "Root");
        tag(token, tree, "Vacant", "Root");
        tag(token, tree, "Other", null);
        tag(token, tree, "Free", null);
        document(token, tree, "Root", "Other");
        document(token, tree, "Leaf", "Other");
        document(token, tree, "Mid", "Leaf", "Side");
        document(token, tree, "Other");
        document(token, tree, "Side", "Free");
        document(token, tree, "Root", "Side", "Other");
        document(token, tree, "Free");
        return tree;
    }

    @Test
    public void documentTaggedOnlyWithTheChildCountsForTheSelectedParent() {
        String token = newUser("accfacetrepro");
        Tree tree = new Tree("Kestrel");
        tag(token, tree, "Parent", null);
        tag(token, tree, "Child", "Parent");
        tag(token, tree, "Extra", null);
        document(token, tree, "Child", "Extra");

        assertSelection(token, tree,
                new Answer(1, counts("Child", 1, "Extra", 1), counts("Child", 1, "Extra", 1)),
                Selection.and("Parent"));
    }

    @Test
    public void selectedParentTakesInEveryLevelBelowIt() {
        String token = newUser("accfacetdeep");
        Tree tree = libraryTree(token, "Osprey");

        // 1, 2, 3, 5 and 6. The unselected descendants keep their own numbers.
        assertSelection(token, tree, new Answer(5,
                counts("Mid", 1, "Leaf", 2, "Side", 3, "Other", 3, "Free", 1),
                counts("Mid", 2, "Leaf", 2, "Side", 3, "Other", 3, "Free", 1)), Selection.and("Root"));
    }

    @Test
    public void andModeNeedsOneTagFromTheScopeOfEachSelectedTag() {
        String token = newUser("accfacetand");
        Tree tree = libraryTree(token, "Heron");

        // 1, 2 and 6. Document 3 has three tags below Root but not Other; 4 has Other only.
        assertSelection(token, tree, new Answer(3,
                counts("Leaf", 1, "Side", 1),
                counts("Mid", 1, "Leaf", 1, "Side", 1)), Selection.and("Root", "Other"));
    }

    @Test
    public void orModeTakesTheScopeOfAnySelectedTag() {
        String token = newUser("accfacetor");
        Tree tree = libraryTree(token, "Plover");

        // 2, 3, 5 and 7. Root is an unselected ancestor and keeps its subtree number.
        assertSelection(token, tree, new Answer(4,
                counts("Leaf", 2, "Side", 2, "Other", 1),
                counts("Root", 3, "Leaf", 2, "Side", 2, "Other", 1)), Selection.or("Mid", "Free"));
    }

    @Test
    public void orModeCountsADocumentOnceWhenSeveralScopesHoldIt() {
        String token = newUser("accfacetoronce");
        Tree tree = libraryTree(token, "Dunlin");

        // 1 to 6; documents 1, 2 and 6 are in both scopes.
        assertSelection(token, tree, new Answer(6,
                counts("Mid", 1, "Leaf", 2, "Side", 3, "Free", 1),
                counts("Mid", 2, "Leaf", 2, "Side", 3, "Free", 1)), Selection.or("Root", "Other"));
    }

    @Test
    public void orModeWithAnAncestorAndItsDescendantAnswersAsForTheAncestor() {
        String token = newUser("accfacetornested");
        Tree tree = libraryTree(token, "Garganey");

        // 1, 2, 3, 5 and 6: the scope of Mid lies within that of Root, and both leave the two maps.
        assertSelection(token, tree, new Answer(5,
                counts("Leaf", 2, "Side", 3, "Other", 3, "Free", 1),
                counts("Leaf", 2, "Side", 3, "Other", 3, "Free", 1)), Selection.or("Root", "Mid"));
    }

    @Test
    public void excludedParentRemovesDocumentsTaggedOnlyBelowItInAndMode() {
        String token = newUser("accfacetexand");
        Tree tree = libraryTree(token, "Curlew");

        // 1, 4 and 6; document 2 carries Leaf, which is below the excluded Mid.
        assertSelection(token, tree, new Answer(3,
                counts("Root", 2, "Side", 1),
                counts("Root", 2, "Side", 1)), Selection.and("Other").without("Mid"));
    }

    @Test
    public void excludedParentRemovesDocumentsTaggedOnlyBelowItInOrMode() {
        String token = newUser("accfacetexor");
        Tree tree = libraryTree(token, "Avocet");

        // 1, 4, 5, 6 and 7.
        assertSelection(token, tree, new Answer(5,
                counts("Root", 2, "Side", 2),
                counts("Root", 3, "Side", 2)), Selection.or("Other", "Free").without("Mid"));
    }

    @Test
    public void excludedParentRemovesDocumentsTaggedOnlyBelowItWithoutASelection() {
        String token = newUser("accfacetexnone");
        Tree tree = libraryTree(token, "Godwit");

        // Only 4 and 7 carry neither Root nor anything below it.
        Answer expected = new Answer(0, counts("Other", 1, "Free", 1), counts("Other", 1, "Free", 1));
        assertSelection(token, tree, expected,
                Selection.and().without("Root"),
                Selection.or().without("Root"));
    }

    @Test
    public void childExcludedFromItsSelectedParentRemovesOnlyTheChildScope() {
        String token = newUser("accfacetexchild");
        Tree tree = libraryTree(token, "Turnstone");

        // 1, 5 and 6 stay; 2 and 3 are in the scope of Mid.
        assertSelection(token, tree, new Answer(3,
                counts("Side", 2, "Other", 2, "Free", 1),
                counts("Side", 2, "Other", 2, "Free", 1)), Selection.and("Root").without("Mid"));
    }

    @Test
    public void excludeTakesCommaSeparatedAndRepeatedValues() {
        String token = newUser("accfacetexlist");
        Tree tree = libraryTree(token, "Sanderling");

        // Without the scopes of Mid (2, 3) and Free (5, 7), 1, 4 and 6 are left.
        Answer expected = new Answer(0,
                counts("Root", 2, "Side", 1, "Other", 3),
                counts("Root", 2, "Side", 1, "Other", 3));
        Assertions.assertAll(
                () -> assertSelection(token, tree, expected, Selection.and().without("Mid", "Free")),
                () -> assertAnswer("one comma-separated value", expected, facets(token, tree, null, "and",
                        tree.id("Mid") + "," + tree.id("Free"))));
    }

    @Test
    public void parentAndChildSelectedTogetherMatchADocumentWithOnlyTheChild() {
        String token = newUser("accfacetchain");
        Tree tree = libraryTree(token, "Whimbrel");

        // 2 and 3. Documents 1, 5 and 6 are under Root but not under Mid.
        assertSelection(token, tree, new Answer(2,
                counts("Leaf", 2, "Side", 1, "Other", 1),
                counts("Leaf", 2, "Side", 1, "Other", 1)), Selection.and("Root", "Mid"));
    }

    @Test
    public void aTagSelectedWithAllItsAncestorsMatchesADocumentWithOnlyThatTag() {
        String token = newUser("accfacetchainall");
        Tree tree = libraryTree(token, "Wryneck");

        // 2 and 3; document 2 carries Leaf alone of the three.
        assertSelection(token, tree, new Answer(2,
                counts("Side", 1, "Other", 1),
                counts("Side", 1, "Other", 1)), Selection.and("Root", "Mid", "Leaf"));
    }

    @Test
    public void totalAndFacetsAgreeWithTheDocumentList() {
        String token = newUser("accfacetagree");
        Tree tree = libraryTree(token, "Lapwing");

        List<String> names = List.of("Root", "Mid", "Leaf", "Side", "Other", "Free");
        List<String[]> selections = new ArrayList<>();
        for (int i = 0; i < names.size(); i++) {
            selections.add(new String[] {names.get(i)});
            for (int j = i + 1; j < names.size(); j++) {
                selections.add(new String[] {names.get(i), names.get(j)});
            }
        }
        List<String> differences = new ArrayList<>();
        for (String[] selected : selections) {
            for (String[] excluded : new String[][] {{}, {"Mid"}, {"Other"}}) {
                for (Selection selection : List.of(
                        Selection.and(selected).without(excluded), Selection.or(selected).without(excluded))) {
                    Map<String, Integer> listedCounts = new TreeMap<>();
                    Map<String, Set<String>> listed = listed(token, tree, selection);
                    listed.values().forEach(tagIds -> tagIds.forEach(tagId -> {
                        if (!selection.selected().contains(tree.nameOf(tagId))) {
                            listedCounts.merge(tree.nameOf(tagId), 1, Integer::sum);
                        }
                    }));
                    Answer answer = facets(token, tree, selection);
                    if (answer.total() != listed.size() || !answer.facets().equals(listedCounts)) {
                        differences.add(selection + " lists " + listed.size() + " " + listedCounts
                                + " but counts " + answer.total() + " " + answer.facets());
                    }
                }
            }
        }
        Assertions.assertTrue(differences.isEmpty(), differences.size() + " selections differ from the document list:\n"
                + String.join("\n", differences));
    }

    @Test
    public void aRepeatedIdCountsAsOneSelectionInAndMode() {
        String token = newUser("accfacettwice");
        Tree tree = libraryTree(token, "Redshank");

        // Side is on 3, 5 and 6; together with Other only 6 is left.
        Answer side = new Answer(3, counts("Root", 1, "Mid", 1, "Leaf", 1, "Other", 1, "Free", 1),
                counts("Root", 3, "Mid", 1, "Leaf", 1, "Other", 1, "Free", 1));
        Answer both = new Answer(1, counts("Root", 1), counts("Root", 1));
        assertFixture(token, tree, Selection.and("Side"), side);
        assertFixture(token, tree, Selection.and("Side", "Other"), both);
        Assertions.assertAll(
                () -> assertAnswer("the same id twice", side,
                        facets(token, tree, tree.id("Side") + "," + tree.id("Side"), "and")),
                () -> assertAnswer("the same id twice beside another one", both, facets(token, tree,
                        String.join(",", tree.id("Side"), tree.id("Other"), tree.id("Side")), "and")));
    }

    @Test
    public void aRepeatedIdCountsAsOneSelectionInOrMode() {
        String token = newUser("accfacettwiceor");
        Tree tree = libraryTree(token, "Greenshank");

        assertAnswer("the same id twice",
                new Answer(3, counts("Root", 1, "Mid", 1, "Leaf", 1, "Other", 1, "Free", 1),
                        counts("Root", 3, "Mid", 1, "Leaf", 1, "Other", 1, "Free", 1)),
                facets(token, tree, tree.id("Side") + "," + tree.id("Side"), "or"));
    }

    @Test
    public void aTagSelectedAndExcludedLeavesNothingOfItsScopeInOrMode() {
        String token = newUser("accfacetbothor");
        Tree tree = libraryTree(token, "Phalarope");

        // Only 4 is left: 2 has Other, but also Leaf from the excluded scope.
        assertSelection(token, tree, new Answer(1, counts(), counts()), Selection.or("Root", "Other").without("Root"));
    }

    @Test
    public void aTagSelectedAndExcludedMatchesNothingInAndMode() {
        String token = newUser("accfacetbothand");
        Tree tree = libraryTree(token, "Stint");

        assertSelection(token, tree, new Answer(0, counts(), counts()), Selection.and("Root").without("Root"));
        assertSelection(token, tree, new Answer(0, counts(), counts()), Selection.and("Root", "Other").without("Root"));
    }

    @Test
    public void trashedDocumentsDoNotCountForASelectedParent() {
        String token = newUser("accfacettrash");
        Tree tree = new Tree("Knot");
        tag(token, tree, "Parent", null);
        tag(token, tree, "Child", "Parent");
        tag(token, tree, "Extra", null);
        document(token, tree, "Child", "Extra");
        trash(token, document(token, tree, "Child", "Extra"));
        trash(token, document(token, tree, "Parent", "Extra"));

        Answer expected = new Answer(1, counts("Child", 1, "Extra", 1), counts("Child", 1, "Extra", 1));
        assertSelection(token, tree, expected,
                Selection.and("Parent"),
                Selection.or("Parent"));
    }

    @Test
    public void trashedDocumentsDoNotCountWithoutASelection() {
        String token = newUser("accfacettrashnone");
        Tree tree = new Tree("Ruff");
        tag(token, tree, "Parent", null);
        tag(token, tree, "Child", "Parent");
        tag(token, tree, "Gone", null);
        document(token, tree, "Child");
        trash(token, document(token, tree, "Child", "Gone"));

        assertSelection(token, tree, new Answer(0, counts("Child", 1), counts("Parent", 1, "Child", 1)),
                Selection.and());
    }

    @Test
    public void withoutASelectionEveryTagHasItsDirectAndItsSubtreeCount() {
        String token = newUser("accfacetnone");
        Tree tree = libraryTree(token, "Snipe");

        Answer expected = new Answer(0,
                counts("Root", 2, "Mid", 1, "Leaf", 2, "Side", 3, "Other", 4, "Free", 2),
                counts("Root", 5, "Mid", 2, "Leaf", 2, "Side", 3, "Other", 4, "Free", 2));
        assertSelection(token, tree, expected, Selection.and());
        for (String mode : new String[] {"and", "or"}) {
            for (String tags : new String[] {null, "", ",", " , ,, "}) {
                assertAnswer("tags='" + tags + "' mode=" + mode, expected, facets(token, tree, tags, mode));
            }
        }
    }

    @Test
    public void blanksAroundAnIdAreIgnored() {
        String token = newUser("accfacetblank");
        Tree tree = libraryTree(token, "Dotterel");

        // Side and Other are together on 6 only.
        assertAnswer("blanks and empty parts", new Answer(1, counts("Root", 1), counts("Root", 1)),
                facets(token, tree, "  " + tree.id("Side") + " , ," + tree.id("Other") + " ", "and"));
    }

    @Test
    public void modeIgnoresCaseAndAnythingButOrMeansAnd() {
        String token = newUser("accfacetmode");
        Tree tree = libraryTree(token, "Pratincole");
        String tags = tree.id("Side") + "," + tree.id("Free");

        // Either tag: 3, 5, 6 and 7. Both tags: 5.
        Answer any = new Answer(4, counts("Root", 1, "Mid", 1, "Leaf", 1, "Other", 1),
                counts("Root", 3, "Mid", 1, "Leaf", 1, "Other", 1));
        Answer all = new Answer(1, counts(), counts("Root", 1));
        for (String mode : new String[] {"or", "OR", "Or"}) {
            assertAnswer("mode=" + mode, any, facets(token, tree, tags, mode));
        }
        for (String mode : new String[] {null, "", "and", "AND", "xor", "any"}) {
            assertAnswer("mode=" + mode, all, facets(token, tree, tags, mode));
        }
    }

    @Test
    public void anAnonymousRequestIsRefused() {
        String token = newUser("accfacetanon");
        Tree tree = new Tree("Jacana");
        tag(token, tree, "Parent", null);

        for (String tags : new String[] {null, tree.id("Parent")}) {
            try (Response response = facetResponse(null, tags, null)) {
                Assertions.assertEquals(403, response.getStatus(), "tags=" + tags);
            }
        }
    }

    @Test
    public void statsAndCoOccurrenceKeepTheirAnswers() {
        String token = newUser("accfacetnear");
        Tree tree = libraryTree(token, "Courser");

        JsonObject stats = target().path("/tag/stats").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).get(JsonObject.class);
        Assertions.assertEquals(counts("Root", 2, "Mid", 1, "Leaf", 2, "Side", 3, "Other", 4, "Free", 2),
                countMap(tree, stats, "stats"), "stats");
        Assertions.assertEquals(counts("Root", 5, "Mid", 2, "Leaf", 2, "Side", 3, "Other", 4, "Free", 2),
                countMap(tree, stats, "subtree_stats"), "subtree_stats");

        JsonObject matrix = target().path("/tag/co-occurrence").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).get(JsonObject.class);
        Map<String, Integer> pairs = new TreeMap<>();
        for (JsonObject pair : matrix.getJsonArray("pairs").getValuesAs(JsonObject.class)) {
            String one = tree.nameOf(pair.getString("tagA"));
            String two = tree.nameOf(pair.getString("tagB"));
            String name = one.compareTo(two) < 0 ? one + "+" + two : two + "+" + one;
            Assertions.assertNull(pairs.put(name, integer(pair.get("count"), "count of " + name)),
                    "the pair " + name + " must be listed once");
        }
        Assertions.assertEquals(counts("Other+Root", 2, "Leaf+Other", 1, "Leaf+Mid", 1, "Mid+Side", 1,
                "Leaf+Side", 1, "Free+Side", 1, "Root+Side", 1, "Other+Side", 1), pairs, "pairs");
    }
}
