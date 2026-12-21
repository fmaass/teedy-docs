package com.sismics.docs.rest;

import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.Query;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

/**
 * Stored parent links that form a loop must not hang or break the facet request.
 *
 * <p>The API refuses to create a loop, so it is written to the database, and taken out again whatever
 * the test's outcome. Every facet request has a read timeout, so a hang is a failure.</p>
 *
 * <p>First is under Second and Second is under First; Twig is under First; Other stands alone.</p>
 *
 * <pre>
 * 1: First    2: Second Other    3: Twig    4: Other
 * </pre>
 */
public class TestAcceptFacetParentLoop extends TestAcceptFacetSupport {
    /**
     * Shorter than elsewhere: here the bound is the watchdog for a walk that never ends.
     */
    @Override
    protected int readTimeoutMs() {
        return 20_000;
    }

    private Tree loopTree(String token, String prefix) {
        Tree tree = new Tree(prefix);
        tag(token, tree, "First", null);
        tag(token, tree, "Second", "First");
        tag(token, tree, "Twig", "First");
        tag(token, tree, "Other", null);
        document(token, tree, "First");
        document(token, tree, "Second", "Other");
        document(token, tree, "Twig");
        document(token, tree, "Other");
        return tree;
    }

    private void withLoop(Tree tree, Runnable requests) {
        try {
            setParent(tree.id("First"), tree.id("Second"));
            requests.run();
        } finally {
            setParent(tree.id("First"), null);
        }
    }

    private static void setParent(String tagId, String parentId) {
        TransactionUtil.handle(() -> {
            Query update = ThreadLocalContext.get().getEntityManager().createNativeQuery(parentId == null
                    ? "update T_TAG set TAG_IDPARENT_C = null where TAG_ID_C = :tagId"
                    : "update T_TAG set TAG_IDPARENT_C = :parentId where TAG_ID_C = :tagId");
            update.setParameter("tagId", tagId);
            if (parentId != null) {
                update.setParameter("parentId", parentId);
            }
            Assertions.assertEquals(1, update.executeUpdate(), "the tag row must exist");
        });
    }

    @Test
    public void aParentLoopDoesNotHangOrFailTheRequest() {
        String token = newUser("accloopanswer");
        Tree tree = loopTree(token, "Merganser");

        withLoop(tree, () -> {
            // Proves that the loop is stored: each of the two tags takes in the other one.
            assertAnswer("no selection", new Answer(0,
                            counts("First", 1, "Second", 1, "Twig", 1, "Other", 2),
                            counts("First", 3, "Second", 3, "Twig", 1, "Other", 2)),
                    facets(token, tree, Selection.and()));
            // Only that each is answered: facets() fails on a timeout and on any status but 200.
            for (String mode : new String[] {"and", "or"}) {
                facets(token, tree, tree.id("First"), mode);
                facets(token, tree, tree.id("First") + "," + tree.id("Second"), mode);
                facets(token, tree, tree.id("Twig"), mode);
                facets(token, tree, tree.id("Other"), mode, tree.id("Second"));
                facets(token, tree, null, mode, tree.id("First"));
            }
        });
    }

    @Test
    public void theScopeOfATagInAParentLoopIsEveryTagItReaches() {
        String token = newUser("accloopscope");
        Tree tree = loopTree(token, "Goosander");

        // Without the loop, First already has the scope it has with it; only Second gains by the loop.
        assertFixture(token, tree, Selection.and("First"), new Answer(3,
                counts("Second", 1, "Twig", 1, "Other", 1),
                counts("Second", 1, "Twig", 1, "Other", 1)));
        Answer excluded = new Answer(0, counts("Other", 1), counts("Other", 1));
        assertFixture(token, tree, Selection.and().without("First"), excluded);

        Answer selected = new Answer(3,
                counts("Second", 1, "Twig", 1, "Other", 1),
                counts("Second", 3, "Twig", 1, "Other", 1));
        withLoop(tree, () -> Assertions.assertAll(
                () -> assertAnswer("First selected, and", selected, facets(token, tree, Selection.and("First"))),
                () -> assertAnswer("First selected, or", selected, facets(token, tree, Selection.or("First"))),
                () -> assertAnswer("First excluded", excluded, facets(token, tree, Selection.and().without("First")))));
    }

    @Test
    public void theLoopWidensTheScopeOfTheTagItGivesNewDescendants() {
        String token = newUser("accloopwider");
        Tree tree = loopTree(token, "Smew");

        // Without the loop, Second has nothing below it. With it, Second reaches First and Twig.
        assertFixture(token, tree, Selection.and("Second"), new Answer(1,
                counts("Other", 1), counts("First", 1, "Other", 1)));
        Answer selected = new Answer(3,
                counts("First", 1, "Twig", 1, "Other", 1),
                counts("First", 3, "Twig", 1, "Other", 1));
        withLoop(tree, () -> Assertions.assertAll(
                () -> assertFacets(token, tree, selected, Selection.and("Second"), Selection.or("Second")),
                // Only document 4 carries none of the three.
                () -> assertFacets(token, tree, new Answer(0, counts("Other", 1), counts("Other", 1)),
                        Selection.and().without("Second")),
                () -> assertFacets(token, tree, new Answer(0, counts(), counts()),
                        Selection.and("Twig").without("Second"), Selection.or("Twig").without("Second"))));
    }
}
