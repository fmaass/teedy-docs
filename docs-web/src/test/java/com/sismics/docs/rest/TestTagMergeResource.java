package com.sismics.docs.rest;

import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.persistence.Query;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Tests merging tags into one (TEEDY-125, the #298 merge idea): POST /tag/merge.
 *
 * <p>The destructive pass is asserted on the database rows it leaves behind, not on its status
 * code: a merge that answered 200 but left a document carrying a source, or carrying the target
 * twice, would look fine to every list screen. Every refusal is followed by a read-back proving
 * the sources and their links are still standing.</p>
 */
public class TestTagMergeResource extends BaseJerseyTest {
    private String createTag(String token, String name, String parentId, String... synonyms) {
        Form form = new Form().param("name", name).param("color", "#3399cc");
        if (parentId != null) {
            form.param("parent", parentId);
        }
        for (String synonym : synonyms) {
            form.param("synonyms", synonym);
        }
        JsonObject json = target().path("/tag").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(form), JsonObject.class);
        return json.getString("id");
    }

    private String createDocument(String token, String title, String... tagIds) {
        Form form = new Form().param("title", title).param("language", "eng");
        for (String tagId : tagIds) {
            form.param("tags", tagId);
        }
        JsonObject json = target().path("/document").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(form), JsonObject.class);
        return json.getString("id");
    }

    private Response merge(String token, String targetId, String name, boolean execute, String... sourceIds) {
        Form form = new Form();
        for (String sourceId : sourceIds) {
            form.param("source", sourceId);
        }
        if (targetId != null) {
            form.param("target", targetId);
        }
        if (name != null) {
            form.param("name", name);
        }
        if (execute) {
            form.param("dryRun", "false");
        }
        return target().path("/tag/merge").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(form));
    }

    private JsonObject mergeOk(String token, String targetId, String name, boolean execute, String... sourceIds) {
        Response response = merge(token, targetId, name, execute, sourceIds);
        Assertions.assertEquals(200, response.getStatus(), "merge answered " + response.getStatus());
        return response.readEntity(JsonObject.class);
    }

    private static String errorType(Response response) {
        return response.readEntity(JsonObject.class).getString("type");
    }

    private Set<String> tagIds(String token) {
        JsonObject json = target().path("/tag/list").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
        Set<String> ids = new HashSet<>();
        for (JsonValue value : json.getJsonArray("tags")) {
            ids.add(value.asJsonObject().getString("id"));
        }
        return ids;
    }

    private JsonObject tagDetail(String token, String tagId) {
        return target().path("/tag/" + tagId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
    }

    private static List<String> strings(JsonArray array) {
        List<String> values = new ArrayList<>();
        for (JsonValue value : array) {
            values.add(((jakarta.json.JsonString) value).getString());
        }
        return values;
    }

    private Set<String> searchIds(String token, String query) {
        WebTarget listTarget = target().path("/document/list").queryParam("search", query);
        JsonArray documents = listTarget.request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class).getJsonArray("documents");
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < documents.size(); i++) {
            ids.add(documents.getJsonObject(i).getString("id"));
        }
        return ids;
    }

    /** One count query against the shared test database, outside any request. */
    private static long count(String sql, String... params) {
        long[] result = new long[1];
        TransactionUtil.handle(() -> {
            Query q = ThreadLocalContext.get().getEntityManager().createNativeQuery(sql);
            for (int i = 0; i < params.length; i++) {
                q.setParameter("p" + i, params[i]);
            }
            result[0] = ((Number) q.getSingleResult()).longValue();
        });
        return result[0];
    }

    /** LIVE link rows between one document and one tag: a duplicate shows up as 2. */
    private static long liveLinks(String documentId, String tagId) {
        return count("select count(*) from T_DOCUMENT_TAG where DOT_IDDOCUMENT_C = :p0"
                + " and DOT_IDTAG_C = :p1 and DOT_DELETEDATE_D is null", documentId, tagId);
    }

    private static long liveAcls(String sourceId, String perm, String targetId) {
        return count("select count(*) from T_ACL where ACL_SOURCEID_C = :p0 and ACL_PERM_C = :p1"
                + " and ACL_TARGETID_C = :p2 and ACL_DELETEDATE_D is null", sourceId, perm, targetId);
    }

    private static long audits(String entityId, String type) {
        return count("select count(*) from T_AUDIT_LOG where LOG_IDENTITY_C = :p0 and LOG_TYPE_C = :p1",
                entityId, type);
    }

    private static boolean tagAlive(String tagId) {
        return count("select count(*) from T_TAG where TAG_ID_C = :p0 and TAG_DELETEDATE_D is null", tagId) == 1;
    }

    /**
     * The core contract. A document that already carried the target keeps exactly ONE target
     * link, and a document carrying two sources ends with one target link, not two. The preview
     * before it names each source's document count and changes nothing.
     */
    @Test
    public void testMergeDedupesDocumentLinks() {
        clientUtil.createUser("merge_dedupe");
        String token = clientUtil.login("merge_dedupe");
        String sourceA = createTag(token, "MergeDedupeA", null);
        String sourceB = createTag(token, "MergeDedupeB", null);
        String targetId = createTag(token, "MergeDedupeT", null);
        String docAT = createDocument(token, "Carries A and the target", sourceA, targetId);
        String docAB = createDocument(token, "Carries both sources", sourceA, sourceB);
        String docB = createDocument(token, "Carries B", sourceB);

        JsonObject preview = mergeOk(token, targetId, null, false, sourceA, sourceB);
        Assertions.assertTrue(preview.getBoolean("dryRun"), "an absent dryRun is a preview");
        Assertions.assertEquals(3, preview.getInt("documentCount"), "three distinct documents end on the target");
        for (JsonValue value : preview.getJsonArray("sources")) {
            JsonObject source = value.asJsonObject();
            Assertions.assertEquals(2, source.getInt("documentCount"), source.getString("name"));
        }
        Assertions.assertEquals(targetId, preview.getJsonObject("target").getString("id"));
        Assertions.assertTrue(tagAlive(sourceA) && tagAlive(sourceB), "the preview deleted nothing");
        Assertions.assertEquals(1, liveLinks(docB, sourceB), "the preview moved nothing");
        Assertions.assertEquals(0, liveLinks(docB, targetId), "the preview linked nothing");

        JsonObject result = mergeOk(token, targetId, null, true, sourceA, sourceB);
        Assertions.assertFalse(result.getBoolean("dryRun"));

        for (String documentId : List.of(docAT, docAB, docB)) {
            Assertions.assertEquals(1, liveLinks(documentId, targetId), "exactly one target link on " + documentId);
            Assertions.assertEquals(0, liveLinks(documentId, sourceA), "no live source A link on " + documentId);
            Assertions.assertEquals(0, liveLinks(documentId, sourceB), "no live source B link on " + documentId);
        }
        Set<String> remaining = tagIds(token);
        Assertions.assertFalse(remaining.contains(sourceA), "source A is gone");
        Assertions.assertFalse(remaining.contains(sourceB), "source B is gone");
        Assertions.assertTrue(remaining.contains(targetId), "the target stays");
        Assertions.assertEquals(1, audits(sourceA, "DELETE"), "the source deletion is audited");
        Assertions.assertEquals(1, audits(sourceB, "DELETE"), "the source deletion is audited");
        Assertions.assertEquals(1, audits(targetId, "UPDATE"), "the merge is audited on the target");

        JsonObject target = tagDetail(token, targetId);
        Assertions.assertEquals("MergeDedupeT", target.getString("name"), "the target keeps its name");
        Assertions.assertEquals("#3399cc", target.getString("color"), "the target keeps its colour");
        Assertions.assertFalse(target.containsKey("parent"), "the target keeps its (root) place");
    }

    /** A source's direct children hang under the target afterwards, not at the root. */
    @Test
    public void testChildrenMoveUnderTheTarget() {
        clientUtil.createUser("merge_children");
        String token = clientUtil.login("merge_children");
        String parentId = createTag(token, "MergeKidsParent", null);
        String sourceId = createTag(token, "MergeKidsSource", null);
        String childId = createTag(token, "MergeKidsChild", sourceId);
        String grandchildId = createTag(token, "MergeKidsGrandchild", childId);
        String targetId = createTag(token, "MergeKidsTarget", parentId);

        mergeOk(token, targetId, null, true, sourceId);

        Assertions.assertEquals(targetId, tagDetail(token, childId).getString("parent"),
                "the direct child moved under the target");
        Assertions.assertEquals(childId, tagDetail(token, grandchildId).getString("parent"),
                "the grandchild stays where it was, under the child");
        Assertions.assertEquals(parentId, tagDetail(token, targetId).getString("parent"),
                "the target's own parent is unchanged");
    }

    /** An auto-tagging rule that pointed at a source points at the target afterwards. */
    @Test
    public void testMatchRulesFollowTheTarget() {
        String token = adminToken();
        String sourceId = createTag(token, "MergeRuleSource", null);
        String targetId = createTag(token, "MergeRuleTarget", null);
        String ruleId = target().path("/tagmatchrule").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form()
                        .param("tag_id", sourceId)
                        .param("rule_type", "TITLE_REGEX")
                        .param("pattern", "merge-rule.*")
                        .param("order", "1")
                        .param("enabled", "true")), JsonObject.class).getString("id");

        mergeOk(token, targetId, null, true, sourceId);

        JsonArray rules = target().path("/tagmatchrule").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class).getJsonArray("rules");
        String ruleTag = null;
        for (JsonValue value : rules) {
            if (value.asJsonObject().getString("id").equals(ruleId)) {
                ruleTag = value.asJsonObject().getString("tag_id");
            }
        }
        Assertions.assertEquals(targetId, ruleTag, "the rule now tags with the target");
    }

    /**
     * A source's name and its synonyms become synonyms of the target, so a search for the old
     * word still finds the documents. A source whose name only differs from the target's in case
     * adds nothing — that name is the target's own, and it is dropped rather than refused.
     */
    @Test
    public void testSynonymsCarryOverAndOldNamesStillSearch() {
        clientUtil.createUser("merge_synonyms");
        String token = clientUtil.login("merge_synonyms");
        String sourceId = createTag(token, "MergeSynOld", null, "MergeSynAlias");
        String sameNameId = createTag(token, "mergesyntarget", null);
        String targetId = createTag(token, "MergeSynTarget", null, "MergeSynKept");
        String documentId = createDocument(token, "Filed under the old word", sourceId);

        mergeOk(token, targetId, null, true, sourceId, sameNameId);

        List<String> synonyms = strings(tagDetail(token, targetId).getJsonArray("synonyms"));
        Assertions.assertEquals(Set.of("MergeSynKept", "MergeSynOld", "MergeSynAlias"), Set.copyOf(synonyms),
                "the target's own synonym stays, the source's name and synonym join it, and the "
                        + "case-variant of the target name is dropped: " + synonyms);
        Assertions.assertEquals(Set.of(documentId), searchIds(token, "tag:MergeSynOld"),
                "the source's old name still finds its document, now through the target");
        Assertions.assertEquals(Set.of(documentId), searchIds(token, "tag:MergeSynAlias"),
                "and so does the source's old synonym");
    }

    /**
     * A carried-over name that collides with a tag the caller can see refuses the whole merge,
     * and nothing at all is written: sources alive, links intact, target synonyms unchanged.
     * Such a collision only arises through a later READ grant, which is how it is staged here.
     */
    @Test
    public void testSynonymCollisionRefusesAndChangesNothing() {
        clientUtil.createUser("merge_coll_owner");
        String ownerToken = clientUtil.login("merge_coll_owner");
        String foreignId = createTag(ownerToken, "MergeCollForeign", null, "MergeCollWord");

        clientUtil.createUser("merge_coll_caller");
        String token = clientUtil.login("merge_coll_caller");
        String sourceId = createTag(token, "MergeCollWord", null);
        String childId = createTag(token, "MergeCollChild", sourceId);
        String targetId = createTag(token, "MergeCollTarget", null);
        String documentId = createDocument(token, "Still on the source", sourceId);

        target().path("/acl").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, ownerToken)
                .put(Entity.form(new Form().param("source", foreignId).param("perm", "READ")
                        .param("target", "merge_coll_caller").param("type", "USER")), JsonObject.class);

        Response response = merge(token, targetId, null, true, sourceId);
        Assertions.assertEquals(400, response.getStatus());
        Assertions.assertEquals("SynonymInUse", errorType(response));

        Assertions.assertTrue(tagAlive(sourceId), "the source survives the refusal");
        Assertions.assertEquals(1, liveLinks(documentId, sourceId), "the document keeps its source link");
        Assertions.assertEquals(0, liveLinks(documentId, targetId), "and gained no target link");
        Assertions.assertEquals(sourceId, tagDetail(token, childId).getString("parent"), "the child did not move");
        Assertions.assertEquals(List.of(), strings(tagDetail(token, targetId).getJsonArray("synonyms")),
                "the target gained no synonym");
        Assertions.assertEquals(0, audits(sourceId, "DELETE"), "no deletion was recorded");
    }

    /**
     * WRITE is needed on every source. A caller holding only READ on one of them is answered
     * exactly like the single-tag delete answers it — not found — and nothing is merged.
     */
    @Test
    public void testReadOnlySourceIsRefusedAsNotFound() {
        clientUtil.createUser("merge_perm_owner");
        String ownerToken = clientUtil.login("merge_perm_owner");
        String foreignId = createTag(ownerToken, "MergePermForeign", null);

        clientUtil.createUser("merge_perm_caller");
        String token = clientUtil.login("merge_perm_caller");
        String ownId = createTag(token, "MergePermOwn", null);
        String targetId = createTag(token, "MergePermTarget", null);
        String documentId = createDocument(token, "On the caller's own source", ownId);

        target().path("/acl").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, ownerToken)
                .put(Entity.form(new Form().param("source", foreignId).param("perm", "READ")
                        .param("target", "merge_perm_caller").param("type", "USER")), JsonObject.class);

        for (boolean execute : new boolean[] { false, true }) {
            Response response = merge(token, targetId, null, execute, ownId, foreignId);
            Assertions.assertEquals(404, response.getStatus(), "execute=" + execute);
        }
        Response readOnlyTarget = merge(token, foreignId, null, true, ownId);
        Assertions.assertEquals(404, readOnlyTarget.getStatus(), "WRITE is needed on the target as well");

        Assertions.assertTrue(tagAlive(ownId), "the caller's own source survives");
        Assertions.assertTrue(tagAlive(foreignId), "the foreign source survives");
        Assertions.assertEquals(1, liveLinks(documentId, ownId), "the link is untouched");

        // The same request without the foreign source goes through, so the 404 above was the
        // permission answer and not an absent route.
        mergeOk(token, targetId, null, true, ownId);
        Assertions.assertEquals(1, liveLinks(documentId, targetId), "the permitted merge moved the link");
    }

    /** Requests that cannot describe a merge are refused by name, before anything is written. */
    @Test
    public void testMalformedRequestsAreRefusedByName() {
        clientUtil.createUser("merge_shape");
        String token = clientUtil.login("merge_shape");
        String topId = createTag(token, "MergeShapeTop", null);
        String midId = createTag(token, "MergeShapeMid", topId);
        String leafId = createTag(token, "MergeShapeLeaf", midId);
        String otherId = createTag(token, "MergeShapeOther", null);

        Response inSubtree = merge(token, leafId, null, true, topId);
        Assertions.assertEquals(400, inSubtree.getStatus());
        Assertions.assertEquals("TagMergeTargetInSubtree", errorType(inSubtree));

        Response self = merge(token, otherId, null, true, otherId, topId);
        Assertions.assertEquals(400, self.getStatus());
        Assertions.assertEquals("TagMergeTargetIsSource", errorType(self));

        Response none = merge(token, otherId, null, true);
        Assertions.assertEquals(400, none.getStatus());
        Assertions.assertEquals("TagMergeNoSource", errorType(none));

        Response duplicate = merge(token, otherId, null, true, topId, topId);
        Assertions.assertEquals(400, duplicate.getStatus());
        Assertions.assertEquals("TagMergeDuplicateSource", errorType(duplicate));

        Response both = merge(token, otherId, "MergeShapeNew", true, topId);
        Assertions.assertEquals(400, both.getStatus());
        Assertions.assertEquals("TagMergeTargetChoice", errorType(both));

        Response neither = merge(token, null, null, true, topId);
        Assertions.assertEquals(400, neither.getStatus());
        Assertions.assertEquals("TagMergeTargetChoice", errorType(neither));

        Assertions.assertEquals(Set.of(topId, midId, leafId, otherId),
                tagIds(token).stream().filter(Set.of(topId, midId, leafId, otherId)::contains)
                        .collect(java.util.stream.Collectors.toSet()),
                "every refusal left every tag standing");
        Assertions.assertEquals(midId, tagDetail(token, leafId).getString("parent"), "the tree is unchanged");
    }

    /**
     * The target ends with the UNION of its own and every source's ACLs, so nobody who could read
     * a source's documents through the tag loses that access — and an ACL both already carried is
     * not duplicated.
     */
    @Test
    public void testAclsAreUnited() {
        clientUtil.createGroup("merge_acl_group");
        clientUtil.createUser("merge_acl_member", "merge_acl_group");
        String memberToken = clientUtil.login("merge_acl_member");
        clientUtil.createUser("merge_acl_owner");
        String token = clientUtil.login("merge_acl_owner");
        String ownerId = idByName("select USE_ID_C from T_USER where USE_USERNAME_C = :name"
                + " and USE_DELETEDATE_D is null", "merge_acl_owner");
        String groupId = idByName("select GRP_ID_C from T_GROUP where GRP_NAME_C = :name"
                + " and GRP_DELETEDATE_D is null", "merge_acl_group");

        String sourceId = createTag(token, "MergeAclSource", null);
        String targetId = createTag(token, "MergeAclTarget", null);
        target().path("/acl").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form().param("source", sourceId).param("perm", "READ")
                        .param("target", "merge_acl_group").param("type", "GROUP")), JsonObject.class);

        Assertions.assertEquals(404, target().path("/tag/" + targetId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, memberToken).get().getStatus(),
                "before the merge the group member cannot read the target");

        mergeOk(token, targetId, null, true, sourceId);

        Assertions.assertEquals(200, target().path("/tag/" + targetId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, memberToken).get().getStatus(),
                "the group's READ on the source now reaches the target");
        Assertions.assertEquals(1, liveAcls(targetId, "READ", groupId), "one group READ row");
        Assertions.assertEquals(1, liveAcls(targetId, "READ", ownerId), "the owner's READ is not duplicated");
        Assertions.assertEquals(1, liveAcls(targetId, "WRITE", ownerId), "the owner's WRITE is not duplicated");
        Assertions.assertEquals(0, count("select count(*) from T_ACL where ACL_SOURCEID_C = :p0"
                + " and ACL_DELETEDATE_D is null", sourceId), "the source's own ACLs are gone");
    }

    private static String idByName(String sql, String name) {
        String[] result = new String[1];
        TransactionUtil.handle(() -> result[0] = (String) ThreadLocalContext.get().getEntityManager()
                .createNativeQuery(sql).setParameter("name", name).getSingleResult());
        return result[0];
    }

    /**
     * A document sitting in the trash when the merge runs comes back from it carrying the target.
     * The trash revives exactly the links it soft-deleted, so those links are re-pointed rather
     * than left aimed at a source that no longer exists.
     */
    @Test
    public void testTrashedDocumentComesBackWithTheTarget() {
        clientUtil.createUser("merge_trash");
        String token = clientUtil.login("merge_trash");
        String sourceId = createTag(token, "MergeTrashSource", null);
        String targetId = createTag(token, "MergeTrashTarget", null);
        String documentId = createDocument(token, "Trashed before the merge", sourceId);
        Assertions.assertEquals(200, target().path("/document/" + documentId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).delete().getStatus());

        mergeOk(token, targetId, null, true, sourceId);

        Assertions.assertEquals(200, target().path("/document/" + documentId + "/restore").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(new Form())).getStatus());
        Assertions.assertEquals(1, liveLinks(documentId, targetId), "the restored document carries the target");
        Assertions.assertEquals(0, liveLinks(documentId, sourceId), "and not the merged-away source");
    }

    private void trash(String token, String documentId) {
        Assertions.assertEquals(200, target().path("/document/" + documentId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).delete().getStatus());
    }

    private void restore(String token, String documentId) {
        Assertions.assertEquals(200, target().path("/document/" + documentId + "/restore").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(new Form())).getStatus());
    }

    private long directDocumentCount(String token, String tagId) {
        JsonObject stats = target().path("/tag/stats").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class).getJsonObject("stats");
        return stats.containsKey(tagId) ? stats.getJsonNumber(tagId).longValue() : 0;
    }

    /** The tags the document API shows on a document, duplicates kept, so a doubled link shows. */
    private List<String> visibleTagIds(String token, String documentId) {
        JsonObject json = target().path("/document/" + documentId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .get(JsonObject.class);
        List<String> ids = new ArrayList<>();
        for (JsonValue value : json.getJsonArray("tags")) {
            ids.add(value.asJsonObject().getString("id"));
        }
        return ids;
    }

    /**
     * A trashed document carrying two of the merged tags holds two trashed links that would both
     * be re-pointed at the target, so only one of them may become a target link. The other still
     * points at its merged-away source, and the restore must not revive it.
     */
    @Test
    public void testTrashedDocumentWithTwoSourcesComesBackWithOneTargetLink() {
        clientUtil.createUser("merge_trash_two");
        String token = clientUtil.login("merge_trash_two");
        String sourceA = createTag(token, "MergeTrashTwoA", null);
        String sourceB = createTag(token, "MergeTrashTwoB", null);
        String targetId = createTag(token, "MergeTrashTwoTarget", null);
        String documentId = createDocument(token, "Trashed with two sources", sourceA, sourceB);
        trash(token, documentId);

        mergeOk(token, targetId, null, true, sourceA, sourceB);
        restore(token, documentId);

        Assertions.assertEquals(1, liveLinks(documentId, targetId), "one target link, not one per source");
        Assertions.assertEquals(0, liveLinks(documentId, sourceA), "no link to the first merged-away source");
        Assertions.assertEquals(0, liveLinks(documentId, sourceB), "nor to the second one");
        Assertions.assertEquals(List.of(targetId), visibleTagIds(token, documentId), "the document shows only the target");
        Assertions.assertEquals(1, directDocumentCount(token, targetId));
    }

    /**
     * A trashed document that already carried the target holds a trashed target link next to the
     * source's; re-pointing the source's too would revive two target links on restore.
     */
    @Test
    public void testTrashedDocumentWithSourceAndTargetComesBackWithOneTargetLink() {
        clientUtil.createUser("merge_trash_both");
        String token = clientUtil.login("merge_trash_both");
        String sourceId = createTag(token, "MergeTrashBothSource", null);
        String targetId = createTag(token, "MergeTrashBothTarget", null);
        String documentId = createDocument(token, "Trashed with source and target", sourceId, targetId);
        trash(token, documentId);

        mergeOk(token, targetId, null, true, sourceId);
        restore(token, documentId);

        Assertions.assertEquals(1, liveLinks(documentId, targetId), "one target link, not two");
        Assertions.assertEquals(0, liveLinks(documentId, sourceId), "and no link to the merged-away source");
        Assertions.assertEquals(List.of(targetId), visibleTagIds(token, documentId), "the document shows only the target");
        Assertions.assertEquals(1, directDocumentCount(token, targetId));
    }

    /**
     * Only the exact word {@code false} merges. Anything else — a different case, padding — is
     * the request this endpoint does not document, and the safe reading of it is a preview.
     */
    @Test
    public void testOnlyTheExactFalseFlagMerges() {
        clientUtil.createUser("merge_flag");
        String token = clientUtil.login("merge_flag");
        String sourceId = createTag(token, "MergeFlagSource", null);
        String targetId = createTag(token, "MergeFlagTarget", null);
        String documentId = createDocument(token, "Stays on the source", sourceId);

        for (String flag : List.of("FALSE", " false ", "no", "0")) {
            JsonObject answer = target().path("/tag/merge").request()
                    .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                    .post(Entity.form(new Form().param("source", sourceId).param("target", targetId)
                            .param("dryRun", flag)), JsonObject.class);
            Assertions.assertTrue(answer.getBoolean("dryRun"), "dryRun=\"" + flag + "\" previews");
        }
        Assertions.assertTrue(tagAlive(sourceId), "no flag but the exact one merged");
        Assertions.assertEquals(1, liveLinks(documentId, sourceId));
        Assertions.assertEquals(0, liveLinks(documentId, targetId));
    }

    /**
     * A merge reaches the named tags and nothing else: a document's other tags stay on it, and
     * an unrelated branch keeps its shape.
     */
    @Test
    public void testMergeTouchesOnlyTheNamedTags() {
        clientUtil.createUser("merge_scope");
        String token = clientUtil.login("merge_scope");
        String sourceId = createTag(token, "MergeScopeSource", null);
        String targetId = createTag(token, "MergeScopeTarget", null);
        String otherId = createTag(token, "MergeScopeOther", null);
        String otherChildId = createTag(token, "MergeScopeOtherChild", otherId);
        String documentId = createDocument(token, "Carries the source and an unrelated tag", sourceId, otherChildId);

        mergeOk(token, targetId, null, true, sourceId);

        Assertions.assertEquals(1, liveLinks(documentId, otherChildId), "the unrelated tag stays on the document");
        Assertions.assertEquals(1, liveLinks(documentId, targetId));
        Assertions.assertTrue(tagAlive(otherId) && tagAlive(otherChildId), "the unrelated branch stays");
        Assertions.assertEquals(otherId, tagDetail(token, otherChildId).getString("parent"),
                "and keeps its shape");
        Assertions.assertFalse(tagDetail(token, otherId).containsKey("parent"), "its root stays a root");
    }

    /**
     * A retried confirm — a double click, or a resend after a lost answer — arrives after the
     * first merge committed. It is refused like any request naming a tag that is gone, and the
     * documents keep exactly one target link.
     */
    @Test
    public void testRetriedMergeIsRefusedAndChangesNothing() {
        clientUtil.createUser("merge_retry");
        String token = clientUtil.login("merge_retry");
        String sourceId = createTag(token, "MergeRetrySource", null);
        String targetId = createTag(token, "MergeRetryTarget", null);
        String documentId = createDocument(token, "Merged once", sourceId);

        mergeOk(token, targetId, null, true, sourceId);
        Response retry = merge(token, targetId, null, true, sourceId);

        Assertions.assertEquals(404, retry.getStatus(), "the second merge names a tag that is gone");
        Assertions.assertEquals(1, liveLinks(documentId, targetId), "still exactly one target link");
        Assertions.assertEquals(1, audits(targetId, "UPDATE"), "and one merge on record");
    }

    /**
     * A new target may take a word a SOURCE used as synonym — that source is merged away, so the
     * word is free — but not a word another visible tag still holds as its synonym.
     */
    @Test
    public void testNewNameMayReuseASourceSynonymButNotAForeignOne() {
        clientUtil.createUser("merge_newsyn");
        String token = clientUtil.login("merge_newsyn");
        String keeperId = createTag(token, "MergeNewSynKeeper", null, "MergeNewSynTaken");
        String sourceA = createTag(token, "MergeNewSynA", null, "MergeNewSynFree");
        String sourceB = createTag(token, "MergeNewSynB", null);

        Response taken = merge(token, null, "MergeNewSynTaken", true, sourceA, sourceB);
        Assertions.assertEquals(400, taken.getStatus());
        Assertions.assertEquals("TagNameIsSynonym", errorType(taken));
        Assertions.assertTrue(tagAlive(sourceA) && tagAlive(sourceB), "the refused merge deleted nothing");
        Assertions.assertEquals(0, count("select count(*) from T_TAG where TAG_NAME_C = :p0", "MergeNewSynTaken"),
                "and the new tag it created was rolled back");

        JsonObject merged = mergeOk(token, null, "MergeNewSynFree", true, sourceA, sourceB);
        String targetId = merged.getJsonObject("target").getString("id");
        Assertions.assertEquals(Set.of("MergeNewSynA", "MergeNewSynB"),
                Set.copyOf(strings(tagDetail(token, targetId).getJsonArray("synonyms"))),
                "the reused word is the name now, not also a synonym");
        Assertions.assertTrue(tagAlive(keeperId), "the unrelated tag is untouched");
    }

    /**
     * A source or target that is not a live tag is not found — on the preview as on the merge,
     * for an administrator (whose ACL check passes for any id) as for a user, and for the id of
     * a document the caller may write, which an ACL check alone would accept.
     */
    @Test
    public void testIdsThatAreNotLiveTagsAreNotFound() {
        String adminToken = adminToken();
        String adminTarget = createTag(adminToken, "MergeLiveAdminTarget", null);
        String adminSource = createTag(adminToken, "MergeLiveAdminSource", null);

        clientUtil.createUser("merge_live");
        String token = clientUtil.login("merge_live");
        String targetId = createTag(token, "MergeLiveTarget", null);
        String sourceId = createTag(token, "MergeLiveSource", null);
        String deletedId = createTag(token, "MergeLiveDeleted", null);
        Assertions.assertEquals(200, target().path("/tag/" + deletedId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).delete().getStatus());
        String documentId = createDocument(token, "Not a tag", sourceId);

        for (boolean execute : new boolean[] { false, true }) {
            String mode = execute ? "merge" : "preview";
            Assertions.assertEquals(404, merge(adminToken, adminTarget, null, execute,
                    "00000000-0000-0000-0000-000000000000").getStatus(), "admin, unknown source, " + mode);
            Assertions.assertEquals(404, merge(adminToken, "00000000-0000-0000-0000-000000000000", null, execute,
                    adminSource).getStatus(), "admin, unknown target, " + mode);
            Assertions.assertEquals(404, merge(token, targetId, null, execute, sourceId, deletedId).getStatus(),
                    "deleted source, " + mode);
            Assertions.assertEquals(404, merge(token, deletedId, null, execute, sourceId).getStatus(),
                    "deleted target, " + mode);
            Assertions.assertEquals(404, merge(token, targetId, null, execute, sourceId, documentId).getStatus(),
                    "a document id as source, " + mode);
            Assertions.assertEquals(404, merge(token, documentId, null, execute, sourceId).getStatus(),
                    "a document id as target, " + mode);
        }
        Assertions.assertTrue(tagAlive(sourceId) && tagAlive(adminSource), "nothing was merged");
        Assertions.assertEquals(1, liveLinks(documentId, sourceId), "the document keeps its tag");
    }

    /** A blank entry among real ones is a malformed list, not a shorter one. */
    @Test
    public void testABlankEntryAmongSourcesIsRefused() {
        clientUtil.createUser("merge_blank");
        String token = clientUtil.login("merge_blank");
        String sourceId = createTag(token, "MergeBlankSource", null);
        String targetId = createTag(token, "MergeBlankTarget", null);

        for (boolean execute : new boolean[] { false, true }) {
            Response response = merge(token, targetId, null, execute, sourceId, "");
            Assertions.assertEquals(400, response.getStatus());
            Assertions.assertEquals("TagMergeBlankSource", errorType(response));
        }
        Assertions.assertTrue(tagAlive(sourceId), "the named source was not merged on its own");
    }

    /** A target given by NAME is created for the caller, and the sources' documents land on it. */
    @Test
    public void testMergeIntoANewTag() {
        clientUtil.createUser("merge_new");
        String token = clientUtil.login("merge_new");
        String sourceA = createTag(token, "MergeNewA", null);
        String sourceB = createTag(token, "MergeNewB", null);
        String docA = createDocument(token, "On A", sourceA);
        String docAB = createDocument(token, "On A and B", sourceA, sourceB);

        JsonObject preview = mergeOk(token, null, "MergeNewTarget", false, sourceA, sourceB);
        Assertions.assertEquals("MergeNewTarget", preview.getJsonObject("target").getString("name"));
        Assertions.assertEquals(2, preview.getInt("documentCount"));
        Assertions.assertTrue(tagAlive(sourceA), "the preview deleted nothing");

        JsonObject result = mergeOk(token, null, "MergeNewTarget", true, sourceA, sourceB);
        String targetId = result.getJsonObject("target").getString("id");

        JsonObject detail = tagDetail(token, targetId);
        Assertions.assertEquals("MergeNewTarget", detail.getString("name"));
        Assertions.assertEquals("merge_new", detail.getString("creator"), "the caller owns the new tag");
        Assertions.assertTrue(detail.getBoolean("writable"), "and may write it");
        Assertions.assertEquals(1, liveLinks(docA, targetId));
        Assertions.assertEquals(1, liveLinks(docAB, targetId));
        Assertions.assertFalse(tagAlive(sourceA) || tagAlive(sourceB), "both sources are gone");
        Assertions.assertEquals(Set.of("MergeNewA", "MergeNewB"),
                Set.copyOf(strings(detail.getJsonArray("synonyms"))));
    }

    /**
     * An administrator passes every ACL check, so for them only the tag's own state can tell that
     * it was merged away.
     */
    @Test
    public void testAnAdministratorCannotUseAMergedAwayTagAsParent() {
        String token = adminToken();
        String sourceId = createTag(token, "MergeParentSource", null);
        String targetId = createTag(token, "MergeParentTarget", null);
        String movedId = createTag(token, "MergeParentMoved", null);
        mergeOk(token, targetId, null, true, sourceId);

        Response created = target().path("/tag").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form().param("name", "MergeParentChild").param("color", "#ff0000")
                        .param("parent", sourceId)));
        Assertions.assertEquals(400, created.getStatus());
        Assertions.assertEquals("ParentNotFound", errorType(created));

        Response moved = target().path("/tag/" + movedId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(new Form().param("name", "MergeParentMoved").param("parent", sourceId)));
        Assertions.assertEquals(400, moved.getStatus());
        Assertions.assertEquals("ParentNotFound", errorType(moved));
    }
}
