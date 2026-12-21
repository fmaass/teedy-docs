package com.sismics.docs.rest;

import org.junit.jupiter.api.Test;

/**
 * The scope of a tag follows child links only through tags the caller can read, and an ID the caller
 * cannot read gives nothing away.
 *
 * <p>The owner's tree is Root, then Mid and Side below it, then Leaf below Mid; Other stands alone.
 * The reader can read all of them except Mid, so for the reader Leaf is not in the scope of Root.</p>
 *
 * <pre>
 * 1: Root Other    2: Leaf Other    3: Side Other    4: Mid Other    5: Mid Leaf    6: Other
 * </pre>
 */
public class TestAcceptFacetTagVisibility extends TestAcceptFacetSupport {
    private static final Answer NOTHING = new Answer(0, counts(), counts());

    /**
     * What the reader gets for Root: documents 1 and 3.
     */
    private static final Answer READER_ROOT =
            new Answer(2, counts("Side", 1, "Other", 2), counts("Side", 1, "Other", 2));

    /**
     * What the owner and an administrator get for Root: documents 1 to 5.
     */
    private static final Answer FULL_ROOT = new Answer(5,
            counts("Mid", 2, "Leaf", 2, "Side", 1, "Other", 4),
            counts("Mid", 3, "Leaf", 2, "Side", 1, "Other", 4));

    private Tree sharedTree(String ownerToken, String prefix, String reader) {
        Tree tree = new Tree(prefix);
        tag(ownerToken, tree, "Root", null);
        tag(ownerToken, tree, "Mid", "Root");
        tag(ownerToken, tree, "Leaf", "Mid");
        tag(ownerToken, tree, "Side", "Root");
        tag(ownerToken, tree, "Other", null);
        document(ownerToken, tree, "Root", "Other");
        document(ownerToken, tree, "Leaf", "Other");
        document(ownerToken, tree, "Side", "Other");
        document(ownerToken, tree, "Mid", "Other");
        document(ownerToken, tree, "Mid", "Leaf");
        document(ownerToken, tree, "Other");
        for (String name : new String[] {"Root", "Leaf", "Side", "Other"}) {
            shareTag(ownerToken, tree, name, reader);
        }
        return tree;
    }

    @Test
    public void theWalkStopsAtATagTheCallerCannotRead() {
        String owner = newUser("accvisstopowner");
        String reader = newUser("accvisstopreader");
        Tree tree = sharedTree(owner, "Bittern", "accvisstopreader").withUnreadable("Mid");

        assertSelection(reader, tree, READER_ROOT,
                Selection.and("Root"),
                Selection.or("Root"));
    }

    @Test
    public void theOwnerOfEveryTagGetsTheWholeSubtree() {
        String owner = newUser("accvisfullowner");
        newUser("accvisfullreader");
        Tree tree = sharedTree(owner, "Egret", "accvisfullreader");

        assertSelection(owner, tree, FULL_ROOT,
                Selection.and("Root"),
                Selection.or("Root"));
    }

    @Test
    public void anAdministratorGetsTheWholeSubtree() {
        String owner = newUser("accvisadminowner");
        newUser("accvisadminreader");
        Tree tree = sharedTree(owner, "Spoonbill", "accvisadminreader");

        assertSelection(adminToken(), tree, FULL_ROOT,
                Selection.and("Root"),
                Selection.or("Root"));
    }

    @Test
    public void excludingAParentStopsAtATagTheCallerCannotRead() {
        String owner = newUser("accvisexowner");
        String reader = newUser("accvisexreader");
        Tree tree = sharedTree(owner, "Gannet", "accvisexreader").withUnreadable("Mid");

        // 2, 4 and 6 stay: for the reader, Leaf and the unreadable Mid are not in the scope of Root.
        Answer expected = new Answer(3, counts("Leaf", 1), counts("Leaf", 1));
        assertSelection(reader, tree, expected,
                Selection.and("Other").without("Root"),
                Selection.or("Other").without("Root"));
        // An unreadable ID beside it changes nothing.
        assertFacets(reader, tree, expected, Selection.and("Other").without("Mid", "Root"));
    }

    @Test
    public void andModeMatchesNothingWhenASelectedIdIsUnknownOrUnreadable() {
        String owner = newUser("accvisandowner");
        String reader = newUser("accvisandreader");
        Tree tree = sharedTree(owner, "Shearwater", "accvisandreader").withUnreadable("Mid");

        // Leaf is below Mid and readable, on documents 2 and 5.
        assertFacets(reader, tree, NOTHING,
                Selection.and("Mid"),
                Selection.and("Mid", "Leaf"),
                Selection.and("Other", "Mid"),
                Selection.and("Nowhere"),
                Selection.and("Nowhere", "Root"));
    }

    @Test
    public void orModeIgnoresAnUnknownOrUnreadableIdWithItsChildren() {
        String owner = newUser("accvisorowner");
        String reader = newUser("accvisorreader");
        Tree tree = sharedTree(owner, "Petrel", "accvisorreader").withUnreadable("Mid");

        assertFixture(reader, tree, Selection.or("Root"), READER_ROOT);
        assertFacets(reader, tree, READER_ROOT,
                Selection.or("Mid", "Root"),
                Selection.or("Root", "Nowhere"));
    }

    @Test
    public void orModeStillCountsAReadableChildSelectedBesideItsUnreadableParent() {
        String owner = newUser("accvischildowner");
        String reader = newUser("accvischildreader");
        Tree tree = sharedTree(owner, "Noddy", "accvischildreader").withUnreadable("Mid");

        // 2 and 5 carry Leaf. Document 4 carries Mid without Leaf, and Mid adds nothing.
        Answer expected = new Answer(2, counts("Other", 1), counts("Other", 1));
        assertFixture(reader, tree, Selection.or("Leaf"), expected);
        assertFacets(reader, tree, expected,
                Selection.or("Mid", "Leaf"),
                Selection.or("Leaf", "Mid"));
    }

    @Test
    public void orModeMatchesNothingWhenNoSelectedIdRemains() {
        String owner = newUser("accvisnoneowner");
        String reader = newUser("accvisnonereader");
        Tree tree = sharedTree(owner, "Fulmar", "accvisnonereader").withUnreadable("Mid");

        assertFacets(reader, tree, NOTHING,
                Selection.or("Mid"),
                Selection.or("Nowhere"),
                Selection.or("Mid", "Nowhere"));
    }

    @Test
    public void excludingABlankUnknownOrUnreadableIdHasNoEffect() {
        String owner = newUser("accvisnoexowner");
        String reader = newUser("accvisnoexreader");
        Tree tree = sharedTree(owner, "Skua", "accvisnoexreader").withUnreadable("Mid");

        // Other is on 1, 2, 3, 4 and 6.
        Answer other = new Answer(5, counts("Root", 1, "Leaf", 1, "Side", 1), counts("Root", 2, "Leaf", 1, "Side", 1));
        Answer none = new Answer(0, counts("Root", 1, "Leaf", 2, "Side", 1, "Other", 5),
                counts("Root", 2, "Leaf", 2, "Side", 1, "Other", 5));
        assertFixture(reader, tree, Selection.and("Other"), other);
        assertFixture(reader, tree, Selection.and(), none);
        for (String name : new String[] {"Mid", "Nowhere"}) {
            assertFacets(reader, tree, other,
                    Selection.and("Other").without(name),
                    Selection.or("Other").without(name));
            assertFacets(reader, tree, none, Selection.and().without(name));
        }
        for (String blank : new String[] {"", " ", " , "}) {
            assertAnswer("exclude='" + blank + "', and", other, facets(reader, tree, tree.id("Other"), "and", blank));
            assertAnswer("exclude='" + blank + "', or", other, facets(reader, tree, tree.id("Other"), "or", blank));
            assertAnswer("exclude='" + blank + "', no selection", none, facets(reader, tree, null, "and", blank));
        }
    }
}
