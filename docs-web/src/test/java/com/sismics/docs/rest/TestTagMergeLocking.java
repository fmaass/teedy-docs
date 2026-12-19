package com.sismics.docs.rest;

import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.Tag;
import com.sismics.docs.core.util.DocumentUtil;
import com.sismics.docs.core.util.TagCreationUtil;
import com.sismics.docs.rest.util.TagMergeUtil;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.Query;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Set;

/**
 * The two halves of a merge — what the preview read, and what the execution writes — against a
 * document whose links change in between (TEEDY-125). Single-threaded: the change is made between
 * the two calls, which is the window a concurrent auto-tagging run would use.
 */
public class TestTagMergeLocking extends BaseTransactionalTest {
    private String createTag(String name, String userId) {
        Tag tag = new Tag();
        tag.setName(name);
        tag.setColor("#3399cc");
        tag.setUserId(userId);
        return TagCreationUtil.createTag(tag, userId);
    }

    private String createDocument(String title, String userId) {
        Document document = new Document();
        document.setUserId(userId);
        document.setLanguage("eng");
        document.setTitle(title);
        document.setCreateDate(new Date());
        return DocumentUtil.createDocument(document, userId).getId();
    }

    private long liveLinks(String documentId, String tagId) {
        Query q = ThreadLocalContext.get().getEntityManager().createNativeQuery(
                "select count(*) from T_DOCUMENT_TAG where DOT_IDDOCUMENT_C = :documentId"
                        + " and DOT_IDTAG_C = :tagId and DOT_DELETEDATE_D is null");
        q.setParameter("documentId", documentId);
        q.setParameter("tagId", tagId);
        return ((Number) q.getSingleResult()).longValue();
    }

    /**
     * A target link the document gained after the preview — the auto-tagging worker applying a
     * rule — is seen by the execution, which inserts nothing for that document.
     */
    @Test
    public void testATargetLinkAddedAfterThePreviewIsNotDuplicated() throws Exception {
        String userId = createUser("tagmerge_lock_dup").getId();
        List<String> targetIdList = List.of(userId);
        String sourceId = createTag("LockDupSource", userId);
        String targetId = createTag("LockDupTarget", userId);
        String documentId = createDocument("Tagged twice over", userId);
        new TagDao().updateTagList(documentId, Set.of(sourceId));

        TagMergeUtil.Request request = TagMergeUtil.validate(List.of(sourceId), targetId, null);
        TagMergeUtil.Merge preview = TagMergeUtil.preview(request, targetIdList);
        Assertions.assertEquals(0, preview.targetDocumentCount(), "the preview saw no target link");

        // BETWEEN THE HALVES: the document gains the target on its own.
        new TagDao().updateTagList(documentId, Set.of(sourceId, targetId));

        TagMergeUtil.execute(request, targetIdList, userId);

        Assertions.assertEquals(1, liveLinks(documentId, targetId), "exactly one live target link");
        Assertions.assertEquals(0, liveLinks(documentId, sourceId), "and no live source link");
    }

    /**
     * The documents a merge locks are exactly the ones it re-links: every document with a live
     * link to a source and every trashed one whose link the trash holds — not a document whose
     * link was removed by hand, and not an unrelated one.
     */
    @Test
    public void testTheLockedDocumentsAreTheOnesTheMergeRelinks() throws Exception {
        String userId = createUser("tagmerge_lock_set").getId();
        String sourceId = createTag("LockSetSource", userId);
        String otherId = createTag("LockSetOther", userId);
        TagDao tagDao = new TagDao();

        String live = createDocument("Live link", userId);
        tagDao.updateTagList(live, Set.of(sourceId));
        String trashed = createDocument("Trashed with its link", userId);
        tagDao.updateTagList(trashed, Set.of(sourceId));
        new DocumentDao().delete(trashed, userId);
        String unlinked = createDocument("Link removed by hand", userId);
        tagDao.updateTagList(unlinked, Set.of(sourceId));
        tagDao.removeTagLinks(unlinked, List.of(sourceId));
        String unrelated = createDocument("Another tag only", userId);
        tagDao.updateTagList(unrelated, Set.of(otherId));

        List<String> expected = new ArrayList<>(List.of(live, trashed));
        expected.sort(null);
        Assertions.assertEquals(expected, TagMergeUtil.lockAffectedDocuments(List.of(sourceId)));
    }

    /**
     * A caller that still names a merged-away tag — read before the merge, like the tags an inbox
     * pass collected at its start — links nothing to it, and every other tag is linked and kept.
     */
    @Test
    public void testAStaleTagIsSkippedAndTheOthersAreLinked() throws Exception {
        String userId = createUser("tagmerge_lock_stale").getId();
        String sourceId = createTag("LockStaleSource", userId);
        String targetId = createTag("LockStaleTarget", userId);
        String keptId = createTag("LockStaleKept", userId);
        String addedId = createTag("LockStaleAdded", userId);
        String documentId = createDocument("Tagged from a stale read", userId);
        TagDao tagDao = new TagDao();
        tagDao.updateTagList(documentId, Set.of(keptId));
        TagMergeUtil.execute(TagMergeUtil.validate(List.of(sourceId), targetId, null), List.of(userId), userId);

        tagDao.updateTagList(documentId, Set.of(keptId, addedId, sourceId));

        Assertions.assertEquals(0, liveLinks(documentId, sourceId), "no link to the merged-away tag");
        Assertions.assertEquals(1, liveLinks(documentId, keptId));
        Assertions.assertEquals(1, liveLinks(documentId, addedId));
    }
}
