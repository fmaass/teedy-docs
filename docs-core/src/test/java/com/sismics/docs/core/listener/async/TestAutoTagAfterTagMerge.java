package com.sismics.docs.core.listener.async;

import com.sismics.docs.BaseTransactionalTest;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.TagMatchRuleDao;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.Tag;
import com.sismics.docs.core.model.jpa.TagMatchRule;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.util.context.ThreadLocalContext;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.Date;
import java.util.List;

/**
 * A file's auto-tagging pass reads the rules before it links anything. When a tag merge lands
 * in between, the rule it matched has since moved to the merge target and its old tag is gone,
 * so the pass must link the target — never the deleted tag, which would leave the document
 * without the assignment the rule now names.
 */
public class TestAutoTagAfterTagMerge extends BaseTransactionalTest {

    @Test
    public void aRuleMergedAwayAfterItMatchedLinksTheMergeTarget() throws Exception {
        User user = createUser("autotag_merge");
        String sourceId = createTag(user, "atm-source");
        String targetId = createTag(user, "atm-target");
        String docId = createDocument(user);

        TagMatchRule rule = new TagMatchRule();
        rule.setTagId(sourceId);
        rule.setRuleType("TITLE_REGEX");
        rule.setPattern("invoice");
        rule.setEnabled(true);
        rule.setOrder(0);
        new TagMatchRuleDao().create(rule);
        ThreadLocalContext.get().getEntityManager().flush();

        // The pass has already read and matched this rule; the merge then moves it and deletes the source.
        List<TagMatchRule> matched = List.of(rule);
        new TagMatchRuleDao().repointTag(sourceId, targetId);
        new TagDao().delete(sourceId, user.getId());
        ThreadLocalContext.get().getEntityManager().flush();

        FileProcessingAsyncListener.applyMatchedRules(docId, matched);

        Assertions.assertEquals(List.of(targetId), liveTagIds(docId));
    }

    @Test
    public void aRuleWhoseTagIsLiveLinksItOnce() throws Exception {
        User user = createUser("autotag_live");
        String tagId = createTag(user, "atl-tag");
        String docId = createDocument(user);

        TagMatchRule rule = new TagMatchRule();
        rule.setTagId(tagId);
        rule.setRuleType("TITLE_REGEX");
        rule.setPattern("invoice");
        rule.setEnabled(true);
        rule.setOrder(0);
        new TagMatchRuleDao().create(rule);
        ThreadLocalContext.get().getEntityManager().flush();

        Assertions.assertEquals(1, FileProcessingAsyncListener.applyMatchedRules(docId, List.of(rule)));
        Assertions.assertEquals(0, FileProcessingAsyncListener.applyMatchedRules(docId, List.of(rule)));
        Assertions.assertEquals(List.of(tagId), liveTagIds(docId));
    }

    private String createTag(User user, String name) throws Exception {
        Tag tag = new Tag();
        tag.setName(name);
        tag.setColor("#3a87ad");
        tag.setUserId(user.getId());
        return new TagDao().create(tag, user.getId());
    }

    private String createDocument(User user) throws Exception {
        Document document = new Document();
        document.setUserId(user.getId());
        document.setLanguage("eng");
        document.setTitle("invoice 2026");
        document.setCreateDate(new Date());
        return new DocumentDao().create(document, user.getId());
    }

    @SuppressWarnings("unchecked")
    private List<String> liveTagIds(String docId) {
        ThreadLocalContext.get().getEntityManager().flush();
        return ThreadLocalContext.get().getEntityManager()
                .createQuery("select dt.tagId from DocumentTag dt where dt.documentId = :d and dt.deleteDate is null")
                .setParameter("d", docId)
                .getResultList();
    }
}
