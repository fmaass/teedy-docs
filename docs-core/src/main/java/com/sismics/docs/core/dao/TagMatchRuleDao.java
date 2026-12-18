package com.sismics.docs.core.dao;

import com.sismics.docs.core.model.jpa.TagMatchRule;
import com.sismics.util.context.ThreadLocalContext;

import jakarta.persistence.EntityManager;
import jakarta.persistence.NoResultException;
import jakarta.persistence.Query;
import jakarta.persistence.TypedQuery;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Tag match rule DAO.
 *
 * @author fmaass
 */
public class TagMatchRuleDao {
    /**
     * Creates a new tag match rule.
     *
     * @param rule Tag match rule
     * @return Created rule ID
     */
    public String create(TagMatchRule rule) {
        rule.setId(UUID.randomUUID().toString());
        rule.setCreateDate(new Date());

        EntityManager em = ThreadLocalContext.get().getEntityManager();
        em.persist(rule);

        return rule.getId();
    }

    /**
     * Updates a tag match rule.
     *
     * @param rule Tag match rule with updated fields
     * @return Updated rule
     */
    public TagMatchRule update(TagMatchRule rule) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select r from TagMatchRule r where r.id = :id and r.deleteDate is null");
        q.setParameter("id", rule.getId());
        TagMatchRule ruleDb = (TagMatchRule) q.getSingleResult();

        ruleDb.setTagId(rule.getTagId());
        ruleDb.setRuleType(rule.getRuleType());
        ruleDb.setPattern(rule.getPattern());
        ruleDb.setOrder(rule.getOrder());
        ruleDb.setEnabled(rule.isEnabled());

        return ruleDb;
    }

    /**
     * Soft-deletes a tag match rule.
     *
     * @param id Rule ID
     */
    public void delete(String id) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select r from TagMatchRule r where r.id = :id and r.deleteDate is null");
        q.setParameter("id", id);
        TagMatchRule ruleDb = (TagMatchRule) q.getSingleResult();
        ruleDb.setDeleteDate(new Date());
    }

    /**
     * Gets an active rule by ID.
     *
     * @param id Rule ID
     * @return Tag match rule or null
     */
    public TagMatchRule getActiveById(String id) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        try {
            Query q = em.createQuery("select r from TagMatchRule r where r.id = :id and r.deleteDate is null");
            q.setParameter("id", id);
            return (TagMatchRule) q.getSingleResult();
        } catch (NoResultException e) {
            return null;
        }
    }

    /**
     * Returns all active rules, ordered by execution order.
     *
     * @return List of enabled tag match rules
     */
    @SuppressWarnings("unchecked")
    public List<TagMatchRule> findAllEnabled() {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select r from TagMatchRule r where r.enabled = true and r.deleteDate is null order by r.order asc");
        return q.getResultList();
    }

    /**
     * Returns all active rules.
     *
     * @return List of all tag match rules
     */
    @SuppressWarnings("unchecked")
    public List<TagMatchRule> findAll() {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select r from TagMatchRule r where r.deleteDate is null order by r.order asc");
        return q.getResultList();
    }

    /**
     * The tags an alive rule points at, DISABLED rules included.
     *
     * <p>Used by tag maintenance (#298): a tag a rule targets is doing a job even with no document
     * on it yet, so removing it as "unused" would silently break the rule. A disabled rule counts
     * too — it is configuration the user can switch back on, not a deletion consent.</p>
     *
     * @return Tag IDs referenced by alive rules (never null)
     */
    public Set<String> findReferencedTagIds() {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<String> q = em.createQuery(
                "select distinct r.tagId from TagMatchRule r where r.deleteDate is null", String.class);
        return new HashSet<>(q.getResultList());
    }

    /**
     * Whether ONE tag is pointed at by an alive rule. The single-tag form of
     * {@link #findReferencedTagIds}, for the re-check a maintenance delete runs immediately before
     * it removes that tag — the batch answer may already be stale by the time the loop reaches
     * this row.
     *
     * @param tagId Tag ID
     * @return true if an alive rule targets it
     */
    public boolean isTagReferenced(String tagId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<Long> q = em.createQuery(
                "select count(r) from TagMatchRule r where r.tagId = :tagId and r.deleteDate is null", Long.class);
        q.setParameter("tagId", tagId);
        return q.getSingleResult() > 0;
    }

    /**
     * Points every alive rule that tags with {@code fromTagId} at {@code toTagId} instead
     * (TEEDY-125 tag merge). Without it a merged-away tag would keep being applied by its rules,
     * to a tag nobody can see any more.
     *
     * @param fromTagId Tag the rules point at now
     * @param toTagId Tag they should point at
     * @return the number of rules repointed
     */
    public int repointTag(String fromTagId, String toTagId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("update TagMatchRule r set r.tagId = :toTagId"
                + " where r.tagId = :fromTagId and r.deleteDate is null");
        q.setParameter("toTagId", toTagId);
        q.setParameter("fromTagId", fromTagId);
        return q.executeUpdate();
    }

    /**
     * Reads where rules point now, straight from the database: a rule entity loaded earlier in
     * the transaction keeps its old tag after a bulk repoint such as {@link #repointTag}.
     *
     * @param ruleIds Rule IDs
     * @return the current tag ID of each rule that is not deleted
     */
    public Set<String> findCurrentTagIds(Collection<String> ruleIds) {
        Set<String> tagIds = new LinkedHashSet<>();
        if (ruleIds == null || ruleIds.isEmpty()) {
            return tagIds;
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<String> q = em.createQuery("select r.tagId from TagMatchRule r"
                + " where r.id in :ruleIds and r.deleteDate is null order by r.order", String.class);
        q.setParameter("ruleIds", new ArrayList<>(ruleIds));
        tagIds.addAll(q.getResultList());
        return tagIds;
    }
}
