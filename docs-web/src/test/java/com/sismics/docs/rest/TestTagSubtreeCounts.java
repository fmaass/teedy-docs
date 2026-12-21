package com.sismics.docs.rest;

import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.Json;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The sidebar tag tree shows, for a parent tag, how many documents a click on it lists. A click
 * searches {@code tag:<parent>}, which includes every descendant tag and counts each document once,
 * so the number must be the DISTINCT document count over the subtree — not the sum of the per-tag
 * counts, which counts a document tagged with a parent AND its child twice.
 */
public class TestTagSubtreeCounts extends BaseJerseyTest {

    @Test
    public void selectedParentCountsCoTagsOnChildOnlyDocuments() {
        clientUtil.createUser("facetparent");
        String token = clientUtil.login("facetparent");
        String parent = createTag(token, "FacetParent", null);
        String child = createTag(token, "FacetChild", parent);
        String other = createTag(token, "FacetOther", null);
        createDocument(token, "Child with another tag", child, other);

        JsonObject list = target().path("/document/list")
                .queryParam("search", "tag:FacetParent")
                .request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
        long listedWithOther = list.getJsonArray("documents").getValuesAs(JsonObject.class).stream()
                .filter(doc -> doc.getJsonArray("tags").getValuesAs(JsonObject.class).stream()
                        .anyMatch(tag -> other.equals(tag.getString("id"))))
                .count();
        Assertions.assertEquals(1, listedWithOther);

        JsonObject body = target().path("/tag/facets")
                .queryParam("tags", parent)
                .request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
        Assertions.assertEquals(listedWithOther, body.getJsonObject("facets").getInt(other, 0),
                "The co-tag on the listed child document must count for the selected parent");
        Assertions.assertEquals(list.getInt("total"), body.getInt("total"));
        Assertions.assertEquals(1, body.getJsonObject("facets").getInt(child, 0));
        Assertions.assertEquals(1, body.getJsonObject("subtree_facets").getInt(child, 0));
    }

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

    @Test
    public void blankSelectionStillExcludesWholeSubtrees() {
        clientUtil.createUser("facetblank");
        String token = clientUtil.login("facetblank");
        String parent = createTag(token, "DropParent", null);
        String child = createTag(token, "DropChild", parent);
        String second = createTag(token, "DropSecond", null);
        String keep = createTag(token, "KeepRoot", null);
        String leaf = createTag(token, "KeepLeaf", keep);
        createDocument(token, "Excluded by parent", child, leaf);
        createDocument(token, "Excluded by second parameter", second, leaf);
        createDocument(token, "One survivor", keep, leaf);

        for (String tags : new String[] {null, "", " , , ", ",\u2003,"}) {
            JsonObject body = facets(token, tags, "or", " " + parent, ", unknown, " + second + " ,");
            assertCounts(body, 0, Map.of(keep, 1, leaf, 1), Map.of(keep, 1, leaf, 1));
        }
    }

    @Test
    public void separateScopesMatchTheListWithoutPrefixSiblings() {
        clientUtil.createUser("facetscopes");
        String token = clientUtil.login("facetscopes");
        String left = createTag(token, "ScopeLeft", null);
        String middle = createTag(token, "LeftMiddle", left);
        String leaf = createTag(token, "LeftLeaf", middle);
        String right = createTag(token, "ScopeRight", null);
        String other = createTag(token, "RightLeaf", right);
        String similar = createTag(token, "ScopeLeftArchive", null);
        String excluded = createTag(token, "ScopeDrop", null);
        String dropped = createTag(token, "DropLeaf", excluded);
        createDocument(token, "Both branches", leaf, other);
        createDocument(token, "Left twice", middle, leaf);
        createDocument(token, "Right alone", right);
        createDocument(token, "ScopeLeft", similar);
        createDocument(token, "Excluded by descendant", left, right, dropped);
        String trash = createDocument(token, "Trashed", leaf, other);
        target().path("/document/" + trash).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).delete(JsonObject.class);

        List<String> selected = List.of(left, right);
        for (String mode : new String[] {"and", "Or", "other"}) {
            boolean or = "or".equalsIgnoreCase(mode);
            JsonObject list = target().path("/document/list")
                    .queryParam("search", "tag:ScopeLeft tag:ScopeRight !tag:ScopeDrop")
                    .queryParam("search[tagMode]", or ? "or" : "and")
                    .request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                    .get(JsonObject.class);
            Assertions.assertEquals(or ? 3 : 1, list.getInt("total"));
            Map<String, Integer> direct = new HashMap<>();
            for (JsonObject doc : list.getJsonArray("documents").getValuesAs(JsonObject.class)) {
                for (JsonObject tag : doc.getJsonArray("tags").getValuesAs(JsonObject.class)) {
                    String id = tag.getString("id");
                    if (!selected.contains(id)) {
                        direct.merge(id, 1, Integer::sum);
                    }
                }
            }
            JsonObject body = facets(token, String.join(",", selected), mode, excluded);
            int leftCount = or ? 2 : 1;
            assertCounts(body, list.getInt("total"), direct, Map.of(middle, leftCount, leaf, leftCount, other, 1));
        }
        assertCounts(facets(token, left, "and", left), 0, Map.of(), Map.of());
        assertCounts(facets(token, left + "," + right, "or", left), 1, Map.of(), Map.of());
    }

    @Test
    public void failedTagResolutionCannotSilentlyRemoveTheFilter() {
        clientUtil.createUser("facetmissing");
        String token = clientUtil.login("facetmissing");
        String parent = createTag(token, "MissingParent", null);
        String child = createTag(token, "MissingChild", parent);
        String other = createTag(token, "MissingOther", null);
        createDocument(token, "Child", child, other);
        createDocument(token, "Unrelated", other);

        assertCounts(facets(token, "missing", "or"), 0, Map.of(), Map.of());
        assertCounts(facets(token, child + ",missing", "and"), 0, Map.of(), Map.of());
        Map<String, Integer> expected = Map.of(child, 1, other, 1);
        assertCounts(facets(token, parent + ",missing", "or", "missing"), 1, expected, expected);
    }

    @Test
    public void repeatedIdsAndOverlappingScopesMatchChildOnlyOnce() {
        clientUtil.createUser("facetrepeated");
        String token = clientUtil.login("facetrepeated");
        String root = createTag(token, "RepeatRoot", null);
        String parent = createTag(token, "RepeatParent", root);
        String child = createTag(token, "RepeatChild", parent);
        createDocument(token, "Only child", child);
        createDocument(token, "Only parent", parent);

        assertCounts(facets(token, " " + parent + ", , " + child + "," + child + " ", null),
                1, Map.of(), Map.of(root, 1));
        assertCounts(facets(token, child + "," + child, "and"), 1, Map.of(), Map.of(root, 1, parent, 1));
        assertCounts(facets(token, parent + "," + child, "or"), 2, Map.of(), Map.of(root, 2));
    }

    @Test
    public void hiddenIntermediateStopsSelectionAndExclusion() {
        clientUtil.createUser("facetowner");
        clientUtil.createUser("facetreader");
        String owner = clientUtil.login("facetowner");
        String reader = clientUtil.login("facetreader");
        String parent = createTag(owner, "SharedParent", null);
        String child = createTag(owner, "SharedChild", parent);
        String hidden = createTag(owner, "HiddenBranch", parent);
        String leaf = createTag(owner, "SharedLeaf", hidden);
        String other = createTag(owner, "SharedOther", null);
        createDocument(owner, "Visible branch", child, other);
        createDocument(owner, "Private tag on readable document", hidden, other);
        createDocument(owner, "Readable grandchild below private tag", leaf, other);
        for (String tag : List.of(parent, child, leaf, other)) {
            target().path("/acl").request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, owner)
                    .put(Entity.form(new Form().param("source", tag).param("perm", "READ")
                            .param("target", "facetreader").param("type", "USER")), JsonObject.class);
        }

        Assertions.assertEquals(1, listedCount(reader, "SharedParent"));
        Map<String, Integer> visible = Map.of(child, 1, other, 1);
        assertCounts(facets(reader, parent, "and"), 1, visible, visible);
        assertCounts(facets(reader, hidden + "," + leaf, "and"), 0, Map.of(), Map.of());
        assertCounts(facets(reader, hidden, "or"), 0, Map.of(), Map.of());
        assertCounts(facets(reader, hidden + "," + leaf, "or"), 1, Map.of(other, 1), Map.of(other, 1));
        assertCounts(facets(reader, other, "or", parent), 2, Map.of(leaf, 1), Map.of(leaf, 1));
        assertCounts(facets(reader, other, "and", hidden), 3,
                Map.of(child, 1, leaf, 1), Map.of(parent, 1, child, 1, leaf, 1));
        assertCounts(facets(adminToken(), parent, "and"), 3,
                Map.of(child, 1, hidden, 1, leaf, 1, other, 3),
                Map.of(child, 1, hidden, 2, leaf, 1, other, 3));
    }

    @Test
    public void storedParentLoopIncludesReachableBranchesOnce() {
        clientUtil.createUser("facetloop");
        String token = clientUtil.login("facetloop");
        String a = createTag(token, "LoopA", null);
        String b = createTag(token, "LoopB", a);
        String leaf = createTag(token, "LoopLeaf", b);
        createDocument(token, "First node", a);
        createDocument(token, "Second node and leaf", b, leaf);
        createDocument(token, "Leaf alone", leaf);
        // The API prevents cycles. Simulate a loop already present in storage.
        TransactionUtil.handle(() -> Assertions.assertEquals(1, ThreadLocalContext.get().getEntityManager()
                .createNativeQuery("update T_TAG set TAG_IDPARENT_C = :parent where TAG_ID_C = :id")
                .setParameter("parent", b).setParameter("id", a).executeUpdate()));

        Assertions.assertTimeoutPreemptively(Duration.ofSeconds(10), () -> {
            assertCounts(facets(token, a, "and"), 3, Map.of(b, 1, leaf, 2), Map.of(b, 3, leaf, 2));
            assertCounts(facets(token, b, "or"), 3, Map.of(a, 1, leaf, 2), Map.of(a, 3, leaf, 2));
            assertCounts(facets(token, null, null, b), 0, Map.of(), Map.of());
        });
    }

    private JsonObject facets(String token, String tags, String mode, String... excludes) {
        WebTarget request = target().path("/tag/facets");
        if (tags != null) {
            request = request.queryParam("tags", tags);
        }
        if (mode != null) {
            request = request.queryParam("mode", mode);
        }
        for (String exclude : excludes) {
            request = request.queryParam("exclude", exclude);
        }
        try (Response response = request.request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).get()) {
            Assertions.assertEquals(200, response.getStatus());
            return response.readEntity(JsonObject.class);
        }
    }

    private static void assertCounts(JsonObject body, int total, Map<String, Integer> direct,
                                     Map<String, Integer> subtree) {
        Assertions.assertEquals(Set.of("facets", "subtree_facets", "total"), body.keySet());
        Assertions.assertEquals(total, body.getInt("total"));
        Assertions.assertEquals(Json.createObjectBuilder(direct).build(), body.getJsonObject("facets"));
        Assertions.assertEquals(Json.createObjectBuilder(subtree).build(), body.getJsonObject("subtree_facets"));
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
