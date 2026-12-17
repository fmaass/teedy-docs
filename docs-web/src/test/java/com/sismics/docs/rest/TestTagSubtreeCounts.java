package com.sismics.docs.rest;

import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

/**
 * The sidebar tag tree shows, for a parent tag, how many documents a click on it lists. A click
 * searches {@code tag:<parent>}, which includes every descendant tag and counts each document once,
 * so the number must be the DISTINCT document count over the subtree — not the sum of the per-tag
 * counts, which counts a document tagged with a parent AND its child twice.
 */
public class TestTagSubtreeCounts extends BaseJerseyTest {

    @Test
    public void parentTreeCountEqualsTheDocumentsItsClickLists() {
        clientUtil.createUser("subtree237owner");
        String token = clientUtil.login("subtree237owner");

        String grandId = createTag(token, "Subtree237Grand", null);
        String parentId = createTag(token, "Subtree237Parent", grandId);
        String childId = createTag(token, "Subtree237Child", parentId);
        String unusedRootId = createTag(token, "Subtree237Unused", null);
        createTag(token, "Subtree237UnusedLeaf", unusedRootId);

        createDocument(token, "Parent and child", parentId, childId);
        createDocument(token, "Child only", childId);
        String trashedId = createDocument(token, "Trashed child", childId);
        target().path("/document/" + trashedId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .delete(JsonObject.class);

        JsonObject body = target().path("/tag/stats").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
        JsonObject stats = body.getJsonObject("stats");
        JsonObject subtree = body.getJsonObject("subtree_stats");
        Assertions.assertNotNull(subtree, "GET /tag/stats must carry subtree_stats");

        int parentListed = listedCount(token, "Subtree237Parent");
        Assertions.assertEquals(2, parentListed, "the click on the parent lists both documents once");
        Assertions.assertEquals(parentListed, subtree.getInt(parentId),
                "the parent's tree number must equal what its click lists");

        // A grandparent with no documents of its own still rolls its subtree up (#66).
        Assertions.assertEquals(listedCount(token, "Subtree237Grand"), subtree.getInt(grandId));
        // A leaf's number is its own count.
        Assertions.assertEquals(listedCount(token, "Subtree237Child"), subtree.getInt(childId));
        Assertions.assertEquals(2, subtree.getInt(childId));
        // An all-unused subtree carries no entry, so the tree shows no badge for it.
        Assertions.assertFalse(subtree.containsKey(unusedRootId));

        // `stats` keeps its direct, per-tag meaning (Manage tags shows it as such).
        Assertions.assertEquals(1, stats.getInt(parentId));
        Assertions.assertEquals(2, stats.getInt(childId));
        Assertions.assertFalse(stats.containsKey(grandId));
    }

    @Test
    public void subtreeCountsStayWithinTheCallersTags() {
        clientUtil.createUser("subtree237alice");
        clientUtil.createUser("subtree237bob");
        String alice = clientUtil.login("subtree237alice");
        String bob = clientUtil.login("subtree237bob");

        String parentId = createTag(alice, "Subtree237AliceParent", null);
        String childId = createTag(alice, "Subtree237AliceChild", parentId);
        createDocument(alice, "Alice both", parentId, childId);

        JsonObject bobSubtree = target().path("/tag/stats").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, bob)
                .get(JsonObject.class).getJsonObject("subtree_stats");
        Assertions.assertNotNull(bobSubtree);
        Assertions.assertFalse(bobSubtree.containsKey(parentId), "another user's tag must not be counted");
        Assertions.assertFalse(bobSubtree.containsKey(childId));
    }

    @Test
    public void facetSubtreeCountsCountEachDocumentOnce() {
        clientUtil.createUser("subtree237facet");
        String token = clientUtil.login("subtree237facet");

        String selectedId = createTag(token, "Subtree237Selected", null);
        String parentId = createTag(token, "Subtree237FacetParent", null);
        String childId = createTag(token, "Subtree237FacetChild", parentId);
        createDocument(token, "Selected parent child", selectedId, parentId, childId);
        createDocument(token, "Selected child", selectedId, childId);
        createDocument(token, "Unselected child", childId);

        for (String mode : new String[] {"and", "or"}) {
            JsonObject body = target().path("/tag/facets")
                    .queryParam("tags", selectedId)
                    .queryParam("mode", mode)
                    .request()
                    .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                    .get(JsonObject.class);
            JsonObject facets = body.getJsonObject("facets");
            JsonObject subtree = body.getJsonObject("subtree_facets");
            Assertions.assertNotNull(subtree, mode + ": GET /tag/facets must carry subtree_facets");
            Assertions.assertEquals(1, facets.getInt(parentId), mode);
            Assertions.assertEquals(2, facets.getInt(childId), mode);
            Assertions.assertEquals(2, subtree.getInt(parentId),
                    mode + ": two selected documents sit under the parent, each counted once");
            Assertions.assertEquals(2, subtree.getInt(childId), mode);
            Assertions.assertFalse(subtree.containsKey(selectedId), mode + ": a selected tag has no facet");
        }
    }

    @Test
    public void facetSubtreeCountsAreEmptyWhenTheSelectionIsNotTheCallers() {
        clientUtil.createUser("subtree237carol");
        clientUtil.createUser("subtree237dave");
        String carol = clientUtil.login("subtree237carol");
        String dave = clientUtil.login("subtree237dave");

        String carolTagId = createTag(carol, "Subtree237CarolTag", null);
        createDocument(carol, "Carol doc", carolTagId);
        String daveParentId = createTag(dave, "Subtree237DaveParent", null);
        String daveChildId = createTag(dave, "Subtree237DaveChild", daveParentId);
        createDocument(dave, "Dave doc", daveParentId, daveChildId);

        // AND: a selected tag the caller cannot read matches no document, so nothing is counted —
        // not the caller's whole library, which is what an unfiltered fallback would answer.
        JsonObject body = target().path("/tag/facets")
                .queryParam("tags", carolTagId)
                .request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, dave)
                .get(JsonObject.class);
        Assertions.assertTrue(body.getJsonObject("facets").isEmpty());
        Assertions.assertTrue(body.getJsonObject("subtree_facets").isEmpty(),
                "an unreadable selection must not fall back to unfiltered subtree counts");
    }

    @Test
    public void aSelectedChildStillCountsTowardsItsUnselectedParent() {
        clientUtil.createUser("subtree237erin");
        String token = clientUtil.login("subtree237erin");

        String parentId = createTag(token, "Subtree237ErinParent", null);
        String childId = createTag(token, "Subtree237ErinChild", parentId);
        createDocument(token, "Erin child one", childId);
        createDocument(token, "Erin child two", childId);

        // What adding the parent to the child selection lists: both documents.
        int listed = target().path("/document/list")
                .queryParam("search", "tag:Subtree237ErinChild tag:Subtree237ErinParent")
                .request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class).getInt("total");
        Assertions.assertEquals(2, listed);

        for (String mode : new String[] {"and", "or"}) {
            JsonObject body = target().path("/tag/facets")
                    .queryParam("tags", childId)
                    .queryParam("mode", mode)
                    .request()
                    .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                    .get(JsonObject.class);
            JsonObject facets = body.getJsonObject("facets");
            JsonObject subtree = body.getJsonObject("subtree_facets");
            // Direct facets keep their meaning: the parent itself is on no matching document.
            Assertions.assertFalse(facets.containsKey(parentId), mode);
            Assertions.assertTrue(subtree.containsKey(parentId),
                    mode + ": the selected child's documents sit under the parent and must count for it");
            Assertions.assertEquals(listed, subtree.getInt(parentId), mode);
            Assertions.assertFalse(subtree.containsKey(childId), mode + ": a selected tag has no facet");
        }
    }

    private int listedCount(String token, String tagName) {
        return target().path("/document/list")
                .queryParam("search", "tag:" + tagName)
                .request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class).getInt("total");
    }

    private String createTag(String token, String name, String parentId) {
        Form form = new Form().param("name", name).param("color", "#123456");
        if (parentId != null) {
            form.param("parent", parentId);
        }
        return target().path("/tag").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(form), JsonObject.class)
                .getString("id");
    }

    private String createDocument(String token, String title, String... tagIds) {
        Form form = new Form().param("title", title).param("language", "eng");
        for (String tagId : tagIds) {
            form.param("tags", tagId);
        }
        return target().path("/document").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(form), JsonObject.class)
                .getString("id");
    }
}
