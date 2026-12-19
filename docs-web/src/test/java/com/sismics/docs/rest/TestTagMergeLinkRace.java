package com.sismics.docs.rest;

import com.sismics.docs.core.constant.ActionType;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.dto.DocumentDto;
import com.sismics.docs.core.model.jpa.Tag;
import com.sismics.docs.core.util.ActionUtil;
import com.sismics.docs.core.util.TagCreationUtil;
import com.sismics.docs.rest.util.TagMergeUtil;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import com.sismics.util.jpa.EMF;
import jakarta.json.Json;
import jakarta.json.JsonObject;
import jakarta.persistence.EntityManager;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.Date;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/**
 * A tag merge racing everything that can attach something to one of its tags: a document link, or
 * a child tag. Each test holds one side in an open transaction, waits until the database reports
 * the other side parked on its locks, and only then commits — so the order is fixed, not timed.
 *
 * <p>PostgreSQL only. The hazard is a foreign-key check that waits out the merge and then accepts
 * the merged-away tag, whose row still exists soft-deleted; H2 locks differently. CI runs this in
 * the docs-web PostgreSQL job.</p>
 */
public class TestTagMergeLinkRace extends BaseJerseyTest {
    private static final String ADMIN = "admin";
    private static final long TIMEOUT_SECONDS = 30;

    private String token;
    private String sourceId;
    private String targetId;

    /** An open transaction of the test's own, and what it keeps waiting. */
    private static final class OpenTransaction implements AutoCloseable {
        private final EntityManager em = EMF.get().createEntityManager();
        private final int pid;

        OpenTransaction() {
            em.getTransaction().begin();
            pid = ((Number) em.createNativeQuery("select pg_backend_pid()").getSingleResult()).intValue();
        }

        <T> T run(Supplier<T> body) {
            EntityManager previous = ThreadLocalContext.get().getEntityManager();
            ThreadLocalContext.get().setEntityManager(em);
            try {
                T result = body.get();
                em.flush();
                return result;
            } finally {
                ThreadLocalContext.get().setEntityManager(previous);
            }
        }

        /** Waits until a session is parked behind this transaction, or the racer ended without waiting. */
        boolean awaitBlocked(CompletableFuture<?> racer) throws InterruptedException {
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(TIMEOUT_SECONDS);
            while (System.nanoTime() < deadline) {
                Number blocked = (Number) em.createNativeQuery("select count(*) from pg_stat_activity"
                        + " where datname = current_database() and " + pid + " = any(pg_blocking_pids(pid))")
                        .getSingleResult();
                if (blocked.intValue() > 0) {
                    return true;
                }
                if (racer.isDone()) {
                    return false;
                }
                Thread.sleep(20);
            }
            return false;
        }

        void commit() {
            em.getTransaction().commit();
        }

        @Override
        public void close() {
            if (em.getTransaction().isActive()) {
                em.getTransaction().rollback();
            }
            em.close();
        }
    }

    @BeforeEach
    public void createTags() {
        Assumptions.assumeTrue(EMF.isDriverPostgresql(), "asserts PostgreSQL row-lock semantics");
        token = adminToken();
        sourceId = createTag("RaceSource");
        targetId = createTag("RaceTarget");
    }

    /** A name of its own each time: a merge leaves the source's name behind as a synonym. */
    private String createTag(String prefix) {
        String name = prefix + System.nanoTime();
        return target().path("/tag").request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form().param("name", name).param("color", "#ff0000")), JsonObject.class)
                .getString("id");
    }

    private static Form documentForm(String title, String... tagIds) {
        Form form = new Form().param("title", title).param("language", "eng");
        for (String tagId : tagIds) {
            form.param("tags", tagId);
        }
        return form;
    }

    private Response putDocument(String title, String... tagIds) {
        return target().path("/document").request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(documentForm(title, tagIds)));
    }

    private String createDocument(String title, String... tagIds) {
        Response response = putDocument(title, tagIds);
        Assertions.assertEquals(200, response.getStatus());
        return response.readEntity(JsonObject.class).getString("id");
    }

    /** The real merge, inside the caller's transaction. */
    private Object merge() {
        return TagMergeUtil.execute(TagMergeUtil.validate(List.of(sourceId), targetId, null), List.of(ADMIN), ADMIN);
    }

    private static <T> T committed(Supplier<T> body) {
        try (OpenTransaction tx = new OpenTransaction()) {
            T result = tx.run(body);
            tx.commit();
            return result;
        }
    }

    /** Runs the racer against a merge that has done all its work but not committed yet. */
    private <T> T raceAgainstOpenMerge(Supplier<T> racer) throws Exception {
        try (OpenTransaction mergeTx = new OpenTransaction()) {
            mergeTx.run(this::merge);
            CompletableFuture<T> racing = CompletableFuture.supplyAsync(racer);
            Assertions.assertTrue(mergeTx.awaitBlocked(racing), "the other side must wait for the merge");
            mergeTx.commit();
            return racing.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        }
    }

    private static void assertRefused(Response response, String type) {
        JsonObject body = response.readEntity(JsonObject.class);
        Assertions.assertEquals(400, response.getStatus(), body.toString());
        Assertions.assertEquals(type, body.getString("type"));
    }

    private static long count(String sql, String parameter) {
        return committed(() -> ((Number) ThreadLocalContext.get().getEntityManager().createNativeQuery(sql)
                .setParameter("p", parameter).getSingleResult()).longValue());
    }

    private void assertNoLinkToTheSource() {
        Assertions.assertEquals(0, count("select count(*) from T_DOCUMENT_TAG where DOT_IDTAG_C = :p"
                + " and DOT_DELETEDATE_D is null", sourceId), "no live link may point at the merged-away tag");
    }

    private void assertNoChildOfTheSource() {
        Assertions.assertEquals(0, count("select count(*) from T_TAG where TAG_IDPARENT_C = :p"
                + " and TAG_DELETEDATE_D is null", sourceId), "no live tag may sit under the merged-away one");
    }

    @SuppressWarnings("unchecked")
    private static List<String> liveTagIds(String documentId) {
        return committed(() -> (List<String>) ThreadLocalContext.get().getEntityManager().createNativeQuery(
                "select DOT_IDTAG_C from T_DOCUMENT_TAG where DOT_IDDOCUMENT_C = :d and DOT_DELETEDATE_D is null"
                        + " order by DOT_IDTAG_C").setParameter("d", documentId).getResultList());
    }

    private static String parentOf(String tagId) {
        return committed(() -> new TagDao().getById(tagId).getParentId());
    }

    private static boolean runAction(ActionType type, String documentId, String tagId) {
        return committed(() -> {
            DocumentDto document = new DocumentDto();
            document.setId(documentId);
            ActionUtil.executeAction(type, Json.createObjectBuilder().add("tag", tagId).build(), document);
            return true;
        });
    }

    /** A document created with the tag is refused as a whole, as with any tag that does not exist. */
    @Test
    public void creatingADocumentWithAMergedAwayTagIsRefused() throws Exception {
        Response response = raceAgainstOpenMerge(() -> putDocument("Raced create", sourceId));

        assertNoLinkToTheSource();
        assertRefused(response, "TagNotFound");
        Assertions.assertEquals(0, count("select count(*) from T_DOCUMENT where DOC_TITLE_C = :p", "Raced create"));
    }

    /** A refused update changes nothing: neither the title nor the tags the document had. */
    @Test
    public void updatingADocumentWithAMergedAwayTagIsRefusedAndKeepsItsTags() throws Exception {
        String otherId = createTag("RaceOther");
        String documentId = createDocument("Before", otherId);

        Response response = raceAgainstOpenMerge(() -> target().path("/document/" + documentId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(documentForm("After", sourceId))));

        assertNoLinkToTheSource();
        assertRefused(response, "TagNotFound");
        Assertions.assertEquals(List.of(otherId), liveTagIds(documentId));
        Assertions.assertEquals(0, count("select count(*) from T_DOCUMENT where DOC_TITLE_C = :p", "After"));
    }

    /** A workflow step cannot be refused for it: the tag is skipped and the other tags stay. */
    @Test
    public void aWorkflowActionSkipsAMergedAwayTagAndKeepsTheOthers() throws Exception {
        String otherId = createTag("RaceOther");
        String documentId = createDocument("Workflow", otherId);

        raceAgainstOpenMerge(() -> runAction(ActionType.ADD_TAG, documentId, sourceId));

        assertNoLinkToTheSource();
        Assertions.assertEquals(List.of(otherId), liveTagIds(documentId));
    }

    /** The merge gives the document the target while the action waits to: one link, not two. */
    @Test
    public void aWorkflowActionAddingTheTargetDoesNotDuplicateTheMergesLink() throws Exception {
        String documentId = createDocument("Workflow target", sourceId);

        raceAgainstOpenMerge(() -> runAction(ActionType.ADD_TAG, documentId, targetId));

        Assertions.assertEquals(List.of(targetId), liveTagIds(documentId));
    }

    /** The other order: a link made before the merge gets its locks is carried to the target. */
    @Test
    public void aLinkMadeFirstIsCarriedToTheTarget() throws Exception {
        String documentId = createDocument("Linked first");
        try (OpenTransaction tagging = new OpenTransaction()) {
            tagging.run(() -> {
                new TagDao().updateTagList(documentId, Set.of(sourceId));
                return true;
            });
            CompletableFuture<Object> merging = CompletableFuture.supplyAsync(() -> committed(this::merge));
            Assertions.assertTrue(tagging.awaitBlocked(merging), "the merge must wait for the link");
            tagging.commit();
            merging.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        }

        assertNoLinkToTheSource();
        Assertions.assertEquals(List.of(targetId), liveTagIds(documentId));
    }

    private String createTrashedDocument(String title, String... tagIds) {
        String documentId = createDocument(title, tagIds);
        Assertions.assertEquals(200, target().path("/document/" + documentId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).delete().getStatus());
        return documentId;
    }

    /** The merge has already moved the trashed link to the target; the restore must revive that one. */
    @Test
    public void aRestoreWaitingOnAMergeBringsTheTargetBack() throws Exception {
        String documentId = createTrashedDocument("Restored second", sourceId);

        Response response = raceAgainstOpenMerge(() -> target().path("/document/" + documentId + "/restore").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).post(Entity.form(new Form())));

        Assertions.assertEquals(200, response.getStatus());
        Assertions.assertEquals(List.of(targetId), liveTagIds(documentId));
    }

    /** The other order: the merge waits for the restore and carries the revived link over. */
    @Test
    public void aMergeWaitingOnARestoreCarriesTheRevivedLinkOver() throws Exception {
        String documentId = createTrashedDocument("Restored first", sourceId);
        try (OpenTransaction restoring = new OpenTransaction()) {
            restoring.run(() -> {
                new DocumentDao().restore(documentId, ADMIN);
                return true;
            });
            CompletableFuture<Object> merging = CompletableFuture.supplyAsync(() -> committed(this::merge));
            Assertions.assertTrue(restoring.awaitBlocked(merging), "the merge must wait for the restore");
            restoring.commit();
            merging.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        }

        Assertions.assertEquals(List.of(targetId), liveTagIds(documentId));
    }

    /** Two people using the same tag at the same time do not wait for each other. */
    @Test
    public void twoTaggersOfTheSameTagDoNotWaitForEachOther() throws Exception {
        String first = createDocument("First tagger");
        try (OpenTransaction tagging = new OpenTransaction()) {
            tagging.run(() -> {
                new TagDao().updateTagList(first, Set.of(sourceId));
                return true;
            });
            CompletableFuture<String> second = CompletableFuture.supplyAsync(() -> createDocument("Second tagger", sourceId));
            Assertions.assertFalse(tagging.awaitBlocked(second), "the second tagger must not wait");
            Assertions.assertEquals(List.of(sourceId), liveTagIds(second.get(TIMEOUT_SECONDS, TimeUnit.SECONDS)));
            tagging.commit();
        }
    }

    /** A child created under a tag being merged away is refused, as with any missing parent. */
    @Test
    public void creatingAChildUnderAMergedAwayTagIsRefused() throws Exception {
        Response response = raceAgainstOpenMerge(() -> target().path("/tag").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form().param("name", "RaceChild").param("color", "#ff0000")
                        .param("parent", sourceId))));

        assertNoChildOfTheSource();
        assertRefused(response, "ParentNotFound");
    }

    @Test
    public void movingATagUnderAMergedAwayTagIsRefused() throws Exception {
        String childId = createTag("RaceChild");

        Response response = raceAgainstOpenMerge(() -> target().path("/tag/" + childId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(new Form().param("name", "RaceChild").param("parent", sourceId))));

        assertNoChildOfTheSource();
        assertRefused(response, "ParentNotFound");
        Assertions.assertNull(parentOf(childId));
    }

    /** Splitting a synonym off puts the new tag next to its origin, so under the same parent. */
    @Test
    public void splittingASynonymUnderAMergedAwayTagIsRefused() throws Exception {
        String synonym = "RaceSynonym" + System.nanoTime();
        String childId = target().path("/tag").request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form().param("name", "RaceChild" + System.nanoTime()).param("color", "#ff0000")
                        .param("parent", sourceId).param("synonyms", synonym)), JsonObject.class).getString("id");

        Response response = raceAgainstOpenMerge(() -> target().path("/tag/" + childId + "/synonym/split").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(new Form().param("name", synonym))));

        assertNoChildOfTheSource();
        assertRefused(response, "ParentNotFound");
        Assertions.assertEquals(targetId, parentOf(childId));
        Assertions.assertEquals(1, count("select count(*) from T_TAG_SYNONYM where TSY_NAME_C = :p"
                + " and TSY_DELETEDATE_D is null", synonym), "the refused split leaves the synonym in place");
    }

    /** Editing the very tag that is merged away answers like editing a deleted tag. */
    @Test
    public void editingAMergedAwayTagIsNotFound() throws Exception {
        Response response = raceAgainstOpenMerge(() -> target().path("/tag/" + sourceId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .post(Entity.form(new Form().param("name", "RaceRenamed"))));

        Assertions.assertEquals(404, response.getStatus());
    }

    /** The other order: a child created first makes the merge wait, and then moves to the target. */
    @Test
    public void aChildCreatedFirstMovesToTheTarget() throws Exception {
        try (OpenTransaction creating = new OpenTransaction()) {
            String childId = creating.run(() -> {
                Tag tag = new Tag();
                tag.setName("RaceChild");
                tag.setColor("#ff0000");
                tag.setUserId(ADMIN);
                tag.setCreateDate(new Date());
                tag.setParentId(sourceId);
                return TagCreationUtil.createTag(tag, ADMIN);
            });
            CompletableFuture<Object> merging = CompletableFuture.supplyAsync(() -> committed(this::merge));
            creating.awaitBlocked(merging);
            creating.commit();
            merging.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);

            assertNoChildOfTheSource();
            Assertions.assertEquals(targetId, parentOf(childId));
        }
    }

    /** A tag edit that already holds its locks finishes while the merge of that tag waits for them. */
    @Test
    public void aTagEditHoldingItsLocksDoesNotDeadlockWithTheMerge() throws Exception {
        try (OpenTransaction editing = new OpenTransaction()) {
            editing.run(() -> new TagDao().lockLiveForLinking(List.of(sourceId, targetId)));
            CompletableFuture<Object> merging = CompletableFuture.supplyAsync(() -> committed(this::merge));
            Assertions.assertTrue(editing.awaitBlocked(merging), "the merge must wait for the edit");
            editing.run(() -> {
                Tag tag = new TagDao().getById(targetId);
                tag.setName("RaceTargetRenamed");
                return new TagDao().update(tag, ADMIN);
            });
            editing.commit();
            merging.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        }

        Assertions.assertEquals(1, count("select count(*) from T_TAG where TAG_ID_C = :p"
                + " and TAG_NAME_C = 'RaceTargetRenamed' and TAG_DELETEDATE_D is null", targetId));
    }
}
