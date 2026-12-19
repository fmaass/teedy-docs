package com.sismics.docs.core.dao;

import com.google.common.base.Joiner;
import com.sismics.docs.core.constant.AuditLogType;
import com.sismics.docs.core.dao.criteria.TagCriteria;
import com.sismics.docs.core.dao.dto.TagCoOccurrence;
import com.sismics.docs.core.dao.dto.TagDto;
import com.sismics.docs.core.model.jpa.DocumentTag;
import com.sismics.docs.core.model.jpa.Tag;
import com.sismics.docs.core.util.AuditLogUtil;
import com.sismics.docs.core.util.SecurityUtil;
import com.sismics.docs.core.util.jpa.QueryParam;
import com.sismics.docs.core.util.jpa.QueryUtil;
import com.sismics.docs.core.util.jpa.SortCriteria;
import com.sismics.util.context.ThreadLocalContext;

import jakarta.persistence.EntityManager;
import jakarta.persistence.NoResultException;
import jakarta.persistence.Query;
import jakarta.persistence.TypedQuery;
import org.hibernate.dialect.Dialect;
import org.hibernate.dialect.PostgreSQLDialect;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import java.util.*;

/**
 * Tag DAO.
 * 
 * @author bgamard
 */
public class TagDao {
    /**
     * Left join restricting the aggregate tag alias {@code dt} to tags the caller has READ access to
     * (bind {@code :targetIdList}); pair with the WHERE condition {@code a.ACL_ID_C is not null}.
     */
    /**
     * SELECT and GROUP BY of the per-tag aggregate facet queries; the pair form lists
     * (tag, document) once each so a caller can de-duplicate documents across several tags.
     */
    private static final String COUNT_SELECT = "select dt.DOT_IDTAG_C, count(distinct dt.DOT_IDDOCUMENT_C) ";
    private static final String PAIR_SELECT = "select distinct dt.DOT_IDTAG_C, dt.DOT_IDDOCUMENT_C ";
    private static final String COUNT_GROUP_BY = "group by dt.DOT_IDTAG_C";

    private static final String TAG_READ_ACL_JOIN =
            "left join T_ACL a on a.ACL_TARGETID_C in (:targetIdList) and a.ACL_SOURCEID_C = dt.DOT_IDTAG_C " +
            "and a.ACL_PERM_C = 'READ' and a.ACL_DELETEDATE_D is null ";

    /**
     * WHERE-clause predicate excluding any document that carries one of the excluded tags
     * (bind {@code :excludeTagIds}). Correlates on the given document-alias column so it can
     * be reused across the aggregate queries. Applied to the COUNTED documents only, leaving
     * the surrounding ACL join/filter path untouched.
     */
    private static String excludeDocPredicate(String docIdColumn) {
        return "and not exists (" +
                "  select 1 from T_DOCUMENT_TAG dtx " +
                "  where dtx.DOT_IDDOCUMENT_C = " + docIdColumn + " " +
                "  and dtx.DOT_IDTAG_C in (:excludeTagIds) " +
                "  and dtx.DOT_DELETEDATE_D is null" +
                ") ";
    }

    /**
     * Normalises a caller-supplied exclude list to the non-null, non-empty ids present, or
     * null when there is nothing to exclude. Mirrors how the selected-tag list is sanitised
     * upstream (blank ids dropped).
     */
    private static List<String> normalizeExcludeIds(List<String> excludeTagIds) {
        if (excludeTagIds == null || excludeTagIds.isEmpty()) {
            return null;
        }
        List<String> ids = new ArrayList<>();
        for (String id : excludeTagIds) {
            if (id != null && !id.isBlank()) {
                ids.add(id.trim());
            }
        }
        return ids.isEmpty() ? null : ids;
    }

    /**
     * Normalises AND ACL-scopes a caller-supplied exclude list: only tags the caller can
     * READ may act as exclusions (same visibility rule as selected tags, via
     * {@link #filterVisibleTagIds}). Excluding an unreadable tag must be a silent no-op —
     * otherwise the resulting count delta would disclose that an invisible tag is attached
     * to documents in the caller's result set. Returns null when nothing survives.
     */
    private List<String> visibleExcludeIds(List<String> excludeTagIds, List<String> targetIdList) {
        List<String> ids = normalizeExcludeIds(excludeTagIds);
        if (ids == null) {
            return null;
        }
        List<String> visible = filterVisibleTagIds(ids, targetIdList);
        return visible == null || visible.isEmpty() ? null : visible;
    }

    /**
     * Appends the FROM / alive-document join / optional ACL join / WHERE prefix shared by the
     * per-tag aggregate facet queries. The aggregate SELECT clause
     * ({@code dt.DOT_IDTAG_C, count(distinct dt.DOT_IDDOCUMENT_C)}) and any query-specific
     * suffix (co-occurrence subquery, GROUP BY) are the caller's responsibility.
     *
     * @param sb Query builder (the caller has already appended the SELECT clause)
     * @param acl Whether the caller's ACL scoping applies (binds {@code :targetIdList})
     * @param excludeIds Visible exclude IDs (binds {@code :excludeTagIds}), or null for none
     */
    private static void appendFacetBase(StringBuilder sb, boolean acl, List<String> excludeIds) {
        sb.append("from T_DOCUMENT_TAG dt " +
                "join T_DOCUMENT d on d.DOC_ID_C = dt.DOT_IDDOCUMENT_C and d.DOC_DELETEDATE_D is null ");
        if (acl) {
            sb.append(TAG_READ_ACL_JOIN);
        }
        sb.append("where dt.DOT_DELETEDATE_D is null ");
        if (acl) {
            sb.append("and a.ACL_ID_C is not null ");
        }
        if (excludeIds != null) {
            sb.append(excludeDocPredicate("dt.DOT_IDDOCUMENT_C"));
        }
    }

    /**
     * Maps aggregate rows of shape {@code [tagId, count]} to a tag-ID → count map.
     *
     * @param rows Native-query result rows
     * @return Map of tag ID to document count
     */
    private static Map<String, Long> rowsToCountMap(List<Object[]> rows) {
        Map<String, Long> result = new HashMap<>();
        for (Object[] row : rows) {
            result.put((String) row[0], ((Number) row[1]).longValue());
        }
        return result;
    }

    /**
     * Maps rows of shape {@code [tagId, documentId]} to a tag-ID → document-IDs map.
     *
     * @param rows Native-query result rows
     * @return Map of tag ID to document IDs
     */
    private static Map<String, Set<String>> rowsToDocumentSets(List<Object[]> rows) {
        Map<String, Set<String>> result = new HashMap<>();
        for (Object[] row : rows) {
            result.computeIfAbsent((String) row[0], k -> new HashSet<>()).add((String) row[1]);
        }
        return result;
    }

    /**
     * Of the given user IDs, those that still own at least one ACTIVE (non-soft-deleted) tag.
     *
     * <p>Ownership, not access: a tag a user merely holds an ACL on belongs to its creator and is not
     * counted here. This mirrors the tag snapshot
     * {@link com.sismics.docs.core.dao.UserDao#reassignOwnedDocuments(String, String)} moves on a
     * reassign-delete, so the two cannot diverge. Answered with ONE grouped query for the whole set;
     * an empty input is answered without querying (an {@code in ()} bind is unsafe on some
     * dialects).</p>
     *
     * @param userIds User IDs to test
     * @return the subset owning at least one active tag (never null)
     */
    public Set<String> findUserIdsWithActiveTags(Collection<String> userIds) {
        if (userIds == null || userIds.isEmpty()) {
            return new HashSet<>();
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<String> q = em.createQuery("select distinct t.userId from Tag t"
                + " where t.userId in :userIds and t.deleteDate is null", String.class);
        q.setParameter("userIds", userIds);
        return new HashSet<>(q.getResultList());
    }

    /**
     * Links that a document would still bring back to a tag. Correlates the document-tag row
     * against its document, and matches EITHER of the two states a link can survive in:
     *
     * <ul>
     *   <li>an ACTIVE document with a live link, and</li>
     *   <li>a TRASHED document whose link was soft-deleted BY that same trash — the delete dates
     *       are equal, which is exactly the predicate {@link DocumentDao#restore} matches on when
     *       it revives the links. A link the user removed by hand before trashing carries a
     *       different date and is correctly NOT matched: restoring will not bring it back.</li>
     * </ul>
     *
     * <p>A permanently deleted document takes its {@code T_DOCUMENT_TAG} rows and its own row with
     * it, so the join excludes it without a further condition.</p>
     */
    private static final String RESTORABLE_LINK_PREDICATE =
            " and ((d.DOC_DELETEDATE_D is null and dt.DOT_DELETEDATE_D is null)" +
            " or (d.DOC_DELETEDATE_D is not null and dt.DOT_DELETEDATE_D = d.DOC_DELETEDATE_D))";

    /**
     * Of the given tags, those a surviving document would still be attached to — the document may
     * be ACTIVE or sitting in the TRASH.
     *
     * <p>Deleting a tag only detaches its LIVE links ({@link #delete} updates the rows whose
     * deleteDate is null), so a tag deleted while a trashed document still references it leaves
     * that row behind pointing at a tag that no longer exists; restoring the document then
     * re-attaches it. This is the authoritative usage set for tag maintenance (#298), and it is
     * deliberately UNSCOPED by ACL — the question is whether anything at all still holds the tag,
     * not whether the caller can see what does.</p>
     *
     * @param tagIds Tag IDs to test
     * @return the subset still referenced by an active or restorable document (never null)
     */
    @SuppressWarnings("unchecked")
    public Set<String> findTagIdsWithDocumentReference(Collection<String> tagIds) {
        if (tagIds == null || tagIds.isEmpty()) {
            return new HashSet<>();
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery("select distinct dt.DOT_IDTAG_C from T_DOCUMENT_TAG dt" +
                " join T_DOCUMENT d on d.DOC_ID_C = dt.DOT_IDDOCUMENT_C" +
                " where dt.DOT_IDTAG_C in (:tagIds)" + RESTORABLE_LINK_PREDICATE);
        q.setParameter("tagIds", tagIds);
        Set<String> used = new HashSet<>();
        for (Object row : q.getResultList()) {
            used.add((String) row);
        }
        return used;
    }

    /**
     * Whether ONE tag is still referenced by an active or restorable document. The single-tag form
     * of {@link #findTagIdsWithDocumentReference}, for the re-check a maintenance delete runs
     * immediately before it removes that tag — the batch form answers a question that may already
     * be stale by the time the loop reaches this row.
     *
     * @param tagId Tag ID
     * @return true if a surviving document still holds it
     */
    public boolean hasDocumentReference(String tagId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery("select count(*) from T_DOCUMENT_TAG dt" +
                " join T_DOCUMENT d on d.DOC_ID_C = dt.DOT_IDDOCUMENT_C" +
                " where dt.DOT_IDTAG_C = :tagId" + RESTORABLE_LINK_PREDICATE);
        q.setParameter("tagId", tagId);
        return ((Number) q.getSingleResult()).longValue() > 0;
    }

    /**
     * The live tags of several documents at once, grouped per document.
     *
     * <p>One query for a whole selection: the tag-reduction run (#293) decides what is redundant
     * from the tags each selected document carries, and a per-document read would make a
     * hundred-document run a hundred queries. Both aliveness conditions are part of the answer —
     * a link the user already removed, and a link left pointing at a deleted tag, are not on the
     * document any more, and a run that still saw them would report removing a tag that is not
     * there.</p>
     *
     * <p>Deliberately UNSCOPED by ACL. The caller intersects with the tags it may read; keeping
     * the invisible ones in the answer is what lets the reduction hand
     * {@link #updateTagList(String, Set, Set)} a deletable set that PRESERVES them.</p>
     *
     * @param documentIds Document IDs to read
     * @return document ID to its live tag IDs; documents with no tags are absent (never null)
     */
    @SuppressWarnings("unchecked")
    public Map<String, Set<String>> findTagIdsByDocumentIds(Collection<String> documentIds) {
        Map<String, Set<String>> byDocument = new HashMap<>();
        if (documentIds == null || documentIds.isEmpty()) {
            return byDocument;
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery("select dt.DOT_IDDOCUMENT_C, dt.DOT_IDTAG_C from T_DOCUMENT_TAG dt"
                + " join T_TAG t on t.TAG_ID_C = dt.DOT_IDTAG_C"
                + " where dt.DOT_IDDOCUMENT_C in (:documentIds) and dt.DOT_DELETEDATE_D is null"
                + " and t.TAG_DELETEDATE_D is null");
        q.setParameter("documentIds", documentIds);
        for (Object row : q.getResultList()) {
            Object[] columns = (Object[]) row;
            byDocument.computeIfAbsent((String) columns[0], key -> new HashSet<>()).add((String) columns[1]);
        }
        return byDocument;
    }

    /**
     * Gets a tag by its ID.
     *
     * @param id Tag ID
     * @return Tag
     */
    public Tag getById(String id) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        try {
            return em.find(Tag.class, id);
        } catch (NoResultException e) {
            return null;
        }
    }

    /**
     * Loads a tag by id under a PESSIMISTIC_WRITE row lock held for the rest of the caller's
     * transaction. Serialises concurrent ACL mutations on the same tag so the last-WRITE lockout
     * guard (AclResource.delete) is a real check-then-act: a second revoke blocks on this row until
     * the first commits, then re-reads the committed ACL state under READ_COMMITTED and sees the
     * reduced holder count. A JVM lock cannot do this — it releases before the transaction commits.
     * Behaves identically on H2 and PostgreSQL (both map to SELECT ... FOR UPDATE).
     *
     * @param id Tag ID
     * @return the locked tag, or null if no such row exists
     */
    public Tag getByIdForUpdate(String id) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select t from Tag t where t.id = :id");
        q.setParameter("id", id);
        q.setLockMode(jakarta.persistence.LockModeType.PESSIMISTIC_WRITE);
        try {
            return (Tag) q.getSingleResult();
        } catch (NoResultException e) {
            return null;
        }
    }

    /**
     * Locks (SELECT ... FOR UPDATE) every tag row where the given user holds an active WRITE USER
     * ACL and the tag is linked to a surviving document owned by a DIFFERENT user. The return value
     * is unused — the method's purpose is acquiring row-level locks that serialize with
     * {@link AclDao#delete}, which takes the same tag-row lock via {@link #getByIdForUpdate}.
     *
     * <p>Lock ordering: the caller holds the user-row lock first (via
     * {@link com.sismics.docs.core.util.CredentialLifecycleUtil#lockActiveUser}), then acquires tag
     * locks here ordered by TAG_ID_C. AclDao.delete holds only the tag lock — no circular
     * dependency, so no deadlock.</p>
     *
     * @param userId User ID whose foreign-linked WRITE tags are locked
     * @return the locked tag IDs (caller does not use the list; the locks are the side-effect)
     */
    @SuppressWarnings("unchecked")
    public List<String> lockForeignLinkedWriteTagIds(String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery(
                "select t.TAG_ID_C from T_TAG t"
                        + " where t.TAG_DELETEDATE_D is null"
                        + " and exists (select 1 from T_ACL a where a.ACL_SOURCEID_C = t.TAG_ID_C"
                        + "   and a.ACL_PERM_C = 'WRITE' and a.ACL_TYPE_C = 'USER'"
                        + "   and a.ACL_TARGETID_C = :userId and a.ACL_DELETEDATE_D is null)"
                        + " and exists (select 1 from T_DOCUMENT_TAG dt"
                        + "   join T_DOCUMENT d on d.DOC_ID_C = dt.DOT_IDDOCUMENT_C"
                        + "   where dt.DOT_IDTAG_C = t.TAG_ID_C and dt.DOT_DELETEDATE_D is null"
                        + "   and d.DOC_DELETEDATE_D is null and d.DOC_IDUSER_C <> :userId)"
                        + " order by t.TAG_ID_C"
                        + " for update");
        q.setParameter("userId", userId);
        return q.getResultList();
    }

    /**
     * Locks the given tag rows with a real {@code SELECT ... FOR UPDATE}, in ascending id order,
     * for a tag merge (TEEDY-125).
     *
     * <p>Native SQL on purpose, and not {@link #getByIdForUpdate}: Hibernate maps PESSIMISTIC_WRITE
     * to {@code FOR NO KEY UPDATE} on PostgreSQL, and that mode does NOT conflict with the
     * {@code FOR KEY SHARE} lock the foreign-key check of a new {@code T_DOCUMENT_TAG} row takes on
     * its tag. Held that weakly, a merge could not stop a document from gaining a link to a source
     * after its last scan of the sources' documents — and that late link would either survive on a
     * deleted tag or race the merge's own insert of the target link. {@code FOR UPDATE} conflicts
     * with {@code FOR KEY SHARE}, so no link to these tags can be inserted until the merge ends.
     * Plain {@code FOR UPDATE} is valid on H2 and PostgreSQL alike.</p>
     *
     * @param tagIds Tag IDs, deleted ones included (the caller re-checks liveness under the lock)
     * @return the IDs of the rows found and locked, ascending
     */
    @SuppressWarnings("unchecked")
    public List<String> lockForMerge(Collection<String> tagIds) {
        if (tagIds == null || tagIds.isEmpty()) {
            return new ArrayList<>();
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery("select t.TAG_ID_C from T_TAG t where t.TAG_ID_C in (:tagIds)"
                + " order by t.TAG_ID_C for update");
        q.setParameter("tagIds", new ArrayList<>(tagIds));
        return q.getResultList();
    }

    /**
     * Locks tag rows ahead of linking documents or child tags to them, and returns those still live.
     *
     * <p>The link insert's own foreign-key check takes a KEY SHARE lock too, but it waits out a
     * tag merge's FOR UPDATE and then succeeds against the merged-away row, which still exists
     * soft-deleted — the new link would point at a tag nobody sees. Taking the lock first and
     * reading the row's delete date under it returns the row as the merge left it, so a caller
     * learns the tag is gone before it links anything. KEY SHARE is used because it blocks only
     * that FOR UPDATE, not ordinary tag edits; H2 knows no share modes and takes FOR UPDATE.</p>
     *
     * @param tagIds Tag IDs, locked in ascending order
     * @return the IDs among them whose tag is live
     */
    @SuppressWarnings("unchecked")
    public Set<String> lockLiveForLinking(Collection<String> tagIds) {
        Set<String> live = new HashSet<>();
        if (tagIds == null || tagIds.isEmpty()) {
            return live;
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Dialect dialect = em.getEntityManagerFactory().unwrap(SessionFactoryImplementor.class)
                .getJdbcServices().getDialect();
        String lock = dialect instanceof PostgreSQLDialect ? "for key share" : "for update";
        Query q = em.createNativeQuery("select t.TAG_ID_C, t.TAG_DELETEDATE_D from T_TAG t"
                + " where t.TAG_ID_C in (:tagIds) order by t.TAG_ID_C " + lock);
        q.setParameter("tagIds", new ArrayList<>(new TreeSet<>(tagIds)));
        for (Object[] row : (List<Object[]>) q.getResultList()) {
            if (row[1] == null) {
                live.add((String) row[0]);
            }
        }
        return live;
    }

    /**
     * Update tags on a document.
     * 
     * @param documentId Document ID
     * @param tagIdSet Set of tag ID
     * @return the tags that were not linked because they no longer exist
     */
    public Set<String> updateTagList(String documentId, Set<String> tagIdSet) {
        return updateTagList(documentId, tagIdSet, null);
    }

    /**
     * Update tags on a document, restricting which existing links may be removed.
     *
     * <p>A tag that is gone — deleted or merged away, possibly while this call waited for that
     * merge — is never linked. The others still are, and the missing ones are returned: a caller
     * acting on a user's request refuses it, a background caller goes on without them.</p>
     *
     * @param documentId Document ID
     * @param tagIdSet Set of tag IDs the document should end up with
     * @param deletableTagIdSet Tags the caller is allowed to remove; existing links whose tag is NOT in
     *                          this set are preserved even if absent from tagIdSet. A null set means all
     *                          links are deletable (system callers with full visibility).
     * @return the tags that were not linked because they no longer exist
     */
    public Set<String> updateTagList(String documentId, Set<String> tagIdSet, Set<String> deletableTagIdSet) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();

        // Before the current links are read, not after: a merge this waits for can have linked the
        // document to its target meanwhile, and links read earlier would lead to a second one.
        Set<String> liveTagIdSet = lockLiveForLinking(tagIdSet);
        Set<String> goneTagIdSet = new TreeSet<>();

        // Get current tag links
        Query q = em.createQuery("select dt from DocumentTag dt where dt.documentId = :documentId and dt.deleteDate is null");
        q.setParameter("documentId", documentId);
        @SuppressWarnings("unchecked")
        List<DocumentTag> documentTagList = q.getResultList();

        // Deleting tags no longer linked. Only remove links the caller is allowed to see/remove;
        // links to tags outside deletableTagIdSet (e.g. tags invisible to the acting user) are preserved.
        for (DocumentTag documentTag : documentTagList) {
            boolean deletable = deletableTagIdSet == null || deletableTagIdSet.contains(documentTag.getTagId());
            if (deletable && !tagIdSet.contains(documentTag.getTagId())) {
                documentTag.setDeleteDate(new Date());
            }
        }
        
        // Adding new tag links
        for (String tagId : tagIdSet) {
            boolean found = false;
            for (DocumentTag documentTag : documentTagList) {
                if (documentTag.getTagId().equals(tagId)) {
                    found = true;
                    break;
                }
            }
            
            if (!found && !liveTagIdSet.contains(tagId)) {
                goneTagIdSet.add(tagId);
            } else if (!found) {
                DocumentTag documentTag = new DocumentTag();
                documentTag.setId(UUID.randomUUID().toString());
                documentTag.setDocumentId(documentId);
                documentTag.setTagId(tagId);
                em.persist(documentTag);
            }
        }
        return goneTagIdSet;
    }
    
    /**
     * REMOVE-ONLY: soft-deletes exactly the given live links between one document and the given
     * tags, and does nothing else.
     *
     * <p>The counterpart of {@link #updateTagList(String, Set, Set)}, and deliberately not a
     * variant of it. That method SYNCHRONIZES a document's links to a target set, which means it
     * can also INSERT — feed it a set assembled a moment earlier and it will both delete a link
     * somebody else added since and re-create one that has gone away in the meantime, including on
     * a document the trash has soft-deleted (whose links carry the document's own delete date, so
     * they read as absent). A caller that only ever wants to take tags OFF a document has no use
     * for either behaviour, and the tag-reduction run (#293) must never add a link.</p>
     *
     * <p>A link that is already gone — removed concurrently, or soft-deleted with its document —
     * is simply not matched, so this is a no-op rather than a resurrection. The returned count is
     * what was ACTUALLY removed, which is what lets a caller report only real changes.</p>
     *
     * @param documentId Document ID
     * @param tagIds Tags to unlink from it
     * @return the number of links removed (0 when none of them was still there)
     */
    public int removeTagLinks(String documentId, Collection<String> tagIds) {
        if (documentId == null || tagIds == null || tagIds.isEmpty()) {
            return 0;
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("update DocumentTag dt set dt.deleteDate = :dateNow"
                + " where dt.documentId = :documentId and dt.tagId in :tagIds and dt.deleteDate is null");
        q.setParameter("dateNow", new Date());
        q.setParameter("documentId", documentId);
        q.setParameter("tagIds", tagIds);
        return q.executeUpdate();
    }

    /**
     * The documents holding a link to any of the given tags that a merge carries over
     * (TEEDY-125): a live link, or one the trash soft-deleted together with its document. A link
     * removed by hand long ago is not one of them.
     *
     * @param tagIds Tag IDs
     * @return the document IDs, without duplicates
     */
    public List<String> findDocumentIdsLinkedTo(Collection<String> tagIds) {
        if (tagIds == null || tagIds.isEmpty()) {
            return new ArrayList<>();
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<String> q = em.createQuery("select distinct dt.documentId from DocumentTag dt"
                + " where dt.tagId in :tagIds and (dt.deleteDate is null"
                + " or exists (select d.id from Document d where d.id = dt.documentId"
                + " and d.deleteDate = dt.deleteDate))", String.class);
        q.setParameter("tagIds", tagIds);
        return q.getResultList();
    }

    /**
     * Gives every document that carries {@code sourceId} a link to {@code targetId} as well,
     * unless it already has one (TEEDY-125 tag merge). The source's own links are left alone:
     * {@link #delete} removes them, so a merge goes through the one deletion path a tag has.
     *
     * <p>Flushed before returning, because merging several sources calls this once per source and
     * the next call's {@code not exists} has to see the links this one inserted — otherwise a
     * document carrying two sources would end up with two target links.</p>
     *
     * @param sourceId Tag whose documents are linked
     * @param targetId Tag they are linked to
     * @return the number of links inserted
     */
    public int linkDocumentsOfTag(String sourceId, String targetId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<String> q = em.createQuery("select distinct dt.documentId from DocumentTag dt"
                + " where dt.tagId = :sourceId and dt.deleteDate is null"
                + " and not exists (select dt2.id from DocumentTag dt2 where dt2.documentId = dt.documentId"
                + " and dt2.tagId = :targetId and dt2.deleteDate is null)", String.class);
        q.setParameter("sourceId", sourceId);
        q.setParameter("targetId", targetId);
        List<String> documentIds = q.getResultList();
        for (String documentId : documentIds) {
            DocumentTag documentTag = new DocumentTag();
            documentTag.setId(UUID.randomUUID().toString());
            documentTag.setDocumentId(documentId);
            documentTag.setTagId(targetId);
            em.persist(documentTag);
        }
        em.flush();
        return documentIds.size();
    }

    /**
     * Re-points the links a TRASHED document holds to {@code sourceId} at {@code targetId}
     * (TEEDY-125 tag merge).
     *
     * <p>The trash soft-deletes a document's links with the document's own delete date, and
     * {@link DocumentDao#restore} revives exactly those rows. Left alone, a document restored after
     * the merge would come back linked to the deleted source and silently without the target. A
     * document that already holds a trashed target link keeps its source row instead, so a restore
     * cannot revive two target links.</p>
     *
     * @param sourceId Tag the trashed links point at
     * @param targetId Tag they should point at
     * @return the number of links re-pointed
     */
    public int repointTrashedLinks(String sourceId, String targetId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("update DocumentTag dt set dt.tagId = :targetId"
                + " where dt.tagId = :sourceId and dt.deleteDate is not null"
                + " and exists (select d.id from Document d where d.id = dt.documentId"
                + " and d.deleteDate = dt.deleteDate)"
                + " and not exists (select dt2.id from DocumentTag dt2 where dt2.documentId = dt.documentId"
                + " and dt2.tagId = :targetId and dt2.deleteDate = dt.deleteDate)");
        q.setParameter("targetId", targetId);
        q.setParameter("sourceId", sourceId);
        return q.executeUpdate();
    }

    /**
     * Moves the direct children of {@code sourceId} under {@code targetId} (TEEDY-125 tag merge).
     * Done before the source is deleted, since {@link #delete} would otherwise lift them to the
     * root.
     *
     * @param sourceId Current parent
     * @param targetId New parent
     * @return the number of tags moved
     */
    public int reparentChildren(String sourceId, String targetId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("update Tag t set t.parentId = :targetId"
                + " where t.parentId = :sourceId and t.deleteDate is null");
        q.setParameter("targetId", targetId);
        q.setParameter("sourceId", sourceId);
        return q.executeUpdate();
    }

    /**
     * Creates a new tag.
     *
     * @param tag Tag
     * @param userId User ID
     * @return New ID
     */
    public String create(Tag tag, String userId) {
        // Create the UUID
        tag.setId(UUID.randomUUID().toString());
        
        // Create the tag
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        tag.setCreateDate(new Date());
        em.persist(tag);
        
        // Create audit log
        AuditLogUtil.create(tag, AuditLogType.CREATE, userId);
        
        return tag.getId();
    }
    
    /**
     * Deletes a tag.
     * 
     * @param tagId Tag ID
     * @param userId User ID
     */
    public void delete(String tagId, String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
            
        // Get the tag
        Query q = em.createQuery("select t from Tag t where t.id = :id and t.deleteDate is null");
        q.setParameter("id", tagId);
        Tag tagDb = (Tag) q.getSingleResult();
        
        // Delete the tag
        Date dateNow = new Date();
        tagDb.setDeleteDate(dateNow);

        // Delete linked data
        q = em.createQuery("update DocumentTag dt set dt.deleteDate = :dateNow where dt.tagId = :tagId and dt.deleteDate is null");
        q.setParameter("dateNow", dateNow);
        q.setParameter("tagId", tagId);
        q.executeUpdate();

        q = em.createQuery("update Acl a set a.deleteDate = :dateNow where a.sourceId = :tagId and a.deleteDate is null");
        q.setParameter("tagId", tagId);
        q.setParameter("dateNow", dateNow);
        q.executeUpdate();

        q = em.createQuery("update Tag t set t.parentId = null where t.parentId = :tagId and t.deleteDate is null");
        q.setParameter("tagId", tagId);
        q.executeUpdate();

        // #280: the tag's synonyms go with it, carrying the SAME timestamp as the tag, its links
        // and its ACLs. A name left resolving to a deleted tag would be a search term no screen
        // can reach to repair, and it would go on blocking that name for every other tag.
        // Placed here rather than at each call site because this method is the single deletion
        // path for a tag: TagResource.delete and both #298 maintenance sweeps
        // (TagMaintenanceUtil.deleteSubtree / deleteUnused) end up in it.
        new TagSynonymDao().deleteByTagId(tagId, dateNow);

        // Create audit log
        AuditLogUtil.create(tagDb, AuditLogType.DELETE, userId);
    }
    
    /**
     * Update a tag.
     * 
     * @param tag Tag to update
     * @param userId User ID
     * @return Updated tag
     */
    public Tag update(Tag tag, String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        
        // Get the tag
        Query q = em.createQuery("select t from Tag t where t.id = :id and t.deleteDate is null");
        q.setParameter("id", tag.getId());
        Tag tagDb = (Tag) q.getSingleResult();
        
        // Update the tag
        tagDb.setName(tag.getName());
        tagDb.setColor(tag.getColor());
        // The icon is written unconditionally, like the parent and unlike the colour: clearing it
        // has to be expressible, and a tag with no icon is the ordinary state rather than an
        // error. The caller decides — it is the caller that knows whether the form omitted the
        // field or asked for no icon.
        tagDb.setIcon(tag.getIcon());
        tagDb.setParentId(tag.getParentId());
        
        // Create audit log
        AuditLogUtil.create(tagDb, AuditLogType.UPDATE, userId);
        
        return tagDb;
    }

    /**
     * Returns the list of all tags.
     *
     * @param criteria Search criteria
     * @param sortCriteria Sort criteria
     * @return List of groups
     */
    public List<TagDto> findByCriteria(TagCriteria criteria, SortCriteria sortCriteria) {
        Map<String, Object> parameterMap = new HashMap<>();
        List<String> criteriaList = new ArrayList<>();

        StringBuilder sb = new StringBuilder("select distinct t.TAG_ID_C as c0, t.TAG_NAME_C as c1, t.TAG_COLOR_C as c2, t.TAG_IDPARENT_C as c3, u.USE_USERNAME_C as c4, t.TAG_ICON_C as c5 ");
        sb.append(" from T_TAG t ");
        sb.append(" join T_USER u on t.TAG_IDUSER_C = u.USE_ID_C ");

        // Add search criterias
        if (criteria.getId() != null) {
            criteriaList.add("t.TAG_ID_C = :id");
            parameterMap.put("id", criteria.getId());
        }
        if (criteria.getTargetIdList() != null && !SecurityUtil.skipAclCheck(criteria.getTargetIdList())) {
            sb.append(" left join T_ACL a on a.ACL_TARGETID_C in (:targetIdList) and a.ACL_SOURCEID_C = t.TAG_ID_C and a.ACL_PERM_C = 'READ' and a.ACL_DELETEDATE_D is null ");
            criteriaList.add("a.ACL_ID_C is not null");
            parameterMap.put("targetIdList", criteria.getTargetIdList());
        }
        if (criteria.getDocumentId() != null) {
            sb.append(" join T_DOCUMENT_TAG dt on dt.DOT_IDTAG_C = t.TAG_ID_C and dt.DOT_DELETEDATE_D is null ");
            criteriaList.add("dt.DOT_IDDOCUMENT_C = :documentId");
            parameterMap.put("documentId", criteria.getDocumentId());
        }

        criteriaList.add("t.TAG_DELETEDATE_D is null");

        sb.append(" where ");
        sb.append(Joiner.on(" and ").join(criteriaList));

        // Perform the search
        QueryParam queryParam = QueryUtil.getSortedQueryParam(new QueryParam(sb.toString(), parameterMap), sortCriteria);
        @SuppressWarnings("unchecked")
        List<Object[]> l = QueryUtil.getNativeQuery(queryParam).getResultList();

        // Assemble results
        List<TagDto> tagDtoList = new ArrayList<>();
        List<String> tagIdList = new ArrayList<>();
        for (Object[] o : l) {
            int i = 0;
            TagDto tagDto = new TagDto()
                    .setId((String) o[i++])
                    .setName((String) o[i++])
                    .setColor((String) o[i++])
                    .setParentId((String) o[i++])
                    .setCreator((String) o[i++])
                    .setIcon((String) o[i]);
            tagDtoList.add(tagDto);
            tagIdList.add(tagDto.getId());
        }

        // #280: every tag read carries its synonyms, in ONE further query for the whole list.
        // Attaching them HERE rather than at each call site is what makes synonym resolution
        // ACL-scoped without a second permission rule: this list has already been narrowed to
        // the tags the caller may READ, so a synonym cannot arrive on a tag that is not in it,
        // and every existing reader of this method (the tag list, the search's tag resolution,
        // the saved filters, the reduction run) gets them without being changed.
        Map<String, List<String>> synonymsByTag = new TagSynonymDao().findByTagIds(tagIdList);
        for (TagDto tagDto : tagDtoList) {
            tagDto.setSynonyms(synonymsByTag.getOrDefault(tagDto.getId(), List.of()));
        }

        return tagDtoList;
    }

    /**
     * True when the aggregate queries must be scoped to the caller's ACL.
     * Null target list or an admin target list (skipAclCheck) means unscoped.
     */
    private boolean isAclScoped(List<String> targetIdList) {
        return targetIdList != null && !SecurityUtil.skipAclCheck(targetIdList);
    }

    /**
     * Returns the subset of the given tag IDs the caller has READ access to.
     * Admin / unscoped callers get the list back unchanged.
     *
     * @param tagIds Tag IDs to filter
     * @param targetIdList Caller ACL target list
     * @return Visible subset of tagIds
     */
    @SuppressWarnings("unchecked")
    private List<String> filterVisibleTagIds(List<String> tagIds, List<String> targetIdList) {
        if (tagIds == null || tagIds.isEmpty() || !isAclScoped(targetIdList)) {
            return tagIds;
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery(
                "select distinct a.ACL_SOURCEID_C from T_ACL a " +
                "where a.ACL_SOURCEID_C in (:tagIds) and a.ACL_TARGETID_C in (:targetIdList) " +
                "and a.ACL_PERM_C = 'READ' and a.ACL_DELETEDATE_D is null");
        q.setParameter("tagIds", tagIds);
        q.setParameter("targetIdList", targetIdList);
        List<String> visible = new ArrayList<>();
        for (Object row : q.getResultList()) {
            visible.add((String) row);
        }
        return visible;
    }

    /**
     * Returns document counts per tag (only counting active documents),
     * scoped to the tags the caller can READ.
     *
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @return Map of tag ID to document count
     */
    public Map<String, Long> getTagDocumentCounts(List<String> targetIdList) {
        return getTagDocumentCounts(targetIdList, null);
    }

    /**
     * Returns document counts per tag (only counting active documents),
     * scoped to the tags the caller can READ, optionally excluding documents that
     * carry any of the given excluded tag IDs.
     *
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are excluded from the counts (null/empty = none)
     * @return Map of tag ID to document count
     */
    @SuppressWarnings("unchecked")
    public Map<String, Long> getTagDocumentCounts(List<String> targetIdList, List<String> excludeTagIds) {
        return rowsToCountMap(tagDocumentQuery(targetIdList, excludeTagIds, false).getResultList());
    }

    /**
     * Same scope as {@link #getTagDocumentCounts(List, List)}, but returns WHICH documents carry
     * each tag rather than how many, so a caller can count the distinct documents of a set of
     * tags (a tag and its descendants) without counting a document twice.
     *
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are left out (null/empty = none)
     * @return Map of tag ID to the IDs of the active documents carrying it
     */
    @SuppressWarnings("unchecked")
    public Map<String, Set<String>> getTagDocumentIds(List<String> targetIdList, List<String> excludeTagIds) {
        return rowsToDocumentSets(tagDocumentQuery(targetIdList, excludeTagIds, true).getResultList());
    }

    private Query tagDocumentQuery(List<String> targetIdList, List<String> excludeTagIds, boolean pairs) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        boolean acl = isAclScoped(targetIdList);
        List<String> excludeIds = visibleExcludeIds(excludeTagIds, targetIdList);
        StringBuilder sb = new StringBuilder(pairs ? PAIR_SELECT : COUNT_SELECT);
        appendFacetBase(sb, acl, excludeIds);
        if (!pairs) {
            sb.append(COUNT_GROUP_BY);
        }
        Query q = em.createNativeQuery(sb.toString());
        if (acl) {
            q.setParameter("targetIdList", targetIdList);
        }
        if (excludeIds != null) {
            q.setParameter("excludeTagIds", excludeIds);
        }
        return q;
    }

    /**
     * Returns tags that co-occur with the given selected tags, with document counts.
     * Used for faceted tag navigation.
     *
     * @param selectedTagIds List of currently selected tag IDs
     * @return Map of tag ID to document count (excludes already-selected tags)
     */
    public Map<String, Long> getCoOccurringTagCounts(List<String> selectedTagIds, List<String> targetIdList) {
        return getCoOccurringTagCounts(selectedTagIds, targetIdList, null);
    }

    /**
     * Returns tags that co-occur (AND logic) with the given selected tags, optionally
     * excluding documents that carry any of the excluded tag IDs.
     *
     * @param selectedTagIds List of currently selected tag IDs
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are excluded from the counts (null/empty = none)
     * @return Map of tag ID to document count (excludes already-selected tags)
     */
    @SuppressWarnings("unchecked")
    public Map<String, Long> getCoOccurringTagCounts(List<String> selectedTagIds, List<String> targetIdList, List<String> excludeTagIds) {
        if (selectedTagIds == null || selectedTagIds.isEmpty()) {
            return getTagDocumentCounts(targetIdList, excludeTagIds);
        }
        Query q = coOccurringQuery(selectedTagIds, targetIdList, excludeTagIds, false);
        return q == null ? new HashMap<>() : rowsToCountMap(q.getResultList());
    }

    /**
     * Same matching documents as {@link #getCoOccurringTagCounts(List, List, List)} (AND logic), but
     * returns which documents carry each tag rather than how many — the selected tags INCLUDED:
     * a selected child's documents still belong to its unselected parent's subtree, so the caller
     * unions first and drops the selected tags from its result afterwards.
     *
     * @param selectedTagIds List of currently selected tag IDs
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are left out (null/empty = none)
     * @return Map of tag ID to document IDs, selected tags included
     */
    @SuppressWarnings("unchecked")
    public Map<String, Set<String>> getCoOccurringTagDocumentIds(List<String> selectedTagIds, List<String> targetIdList, List<String> excludeTagIds) {
        if (selectedTagIds == null || selectedTagIds.isEmpty()) {
            return getTagDocumentIds(targetIdList, excludeTagIds);
        }
        Query q = coOccurringQuery(selectedTagIds, targetIdList, excludeTagIds, true);
        return q == null ? new HashMap<>() : rowsToDocumentSets(q.getResultList());
    }

    /**
     * The AND co-occurrence query, or null when no document can qualify.
     */
    private Query coOccurringQuery(List<String> selectedTagIds, List<String> targetIdList, List<String> excludeTagIds, boolean pairs) {
        // AND semantics: an invisible selected tag means the caller cannot match on it,
        // so no document qualifies and no co-occurring tag should be returned.
        List<String> visibleSelected = filterVisibleTagIds(selectedTagIds, targetIdList);
        if (visibleSelected.size() < selectedTagIds.size()) {
            return null;
        }

        EntityManager em = ThreadLocalContext.get().getEntityManager();
        boolean acl = isAclScoped(targetIdList);
        List<String> excludeIds = visibleExcludeIds(excludeTagIds, targetIdList);
        StringBuilder sb = new StringBuilder(pairs ? PAIR_SELECT : COUNT_SELECT);
        appendFacetBase(sb, acl, excludeIds);
        if (!pairs) {
            sb.append("and dt.DOT_IDTAG_C not in (:selectedTagIds) ");
        }
        sb.append("and dt.DOT_IDDOCUMENT_C in (" +
                "  select dt2.DOT_IDDOCUMENT_C from T_DOCUMENT_TAG dt2 " +
                "  where dt2.DOT_IDTAG_C in (:selectedTagIds) " +
                "  and dt2.DOT_DELETEDATE_D is null " +
                "  group by dt2.DOT_IDDOCUMENT_C " +
                "  having count(distinct dt2.DOT_IDTAG_C) = :selectedCount" +
                ") ");
        if (!pairs) {
            sb.append(COUNT_GROUP_BY);
        }
        Query q = em.createNativeQuery(sb.toString());
        if (acl) {
            q.setParameter("targetIdList", targetIdList);
        }
        if (excludeIds != null) {
            q.setParameter("excludeTagIds", excludeIds);
        }
        q.setParameter("selectedTagIds", selectedTagIds);
        q.setParameter("selectedCount", (long) selectedTagIds.size());
        return q;
    }

    /**
     * Counts documents matching all the given tags (AND logic).
     *
     * @param tagIds Tag IDs
     * @return Number of matching documents
     */
    public long countDocumentsWithAllTags(List<String> tagIds, List<String> targetIdList) {
        return countDocumentsWithAllTags(tagIds, targetIdList, null);
    }

    /**
     * Counts documents matching all the given tags (AND logic), optionally excluding
     * documents that carry any of the excluded tag IDs.
     *
     * @param tagIds Tag IDs
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are excluded from the count (null/empty = none)
     * @return Number of matching documents
     */
    public long countDocumentsWithAllTags(List<String> tagIds, List<String> targetIdList, List<String> excludeTagIds) {
        if (tagIds == null || tagIds.isEmpty()) {
            return 0;
        }
        // AND semantics: if any selected tag is not visible to the caller, no document matches.
        if (filterVisibleTagIds(tagIds, targetIdList).size() < tagIds.size()) {
            return 0;
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        List<String> excludeIds = visibleExcludeIds(excludeTagIds, targetIdList);
        StringBuilder sb = new StringBuilder(
                "select count(*) from (" +
                "  select dt.DOT_IDDOCUMENT_C from T_DOCUMENT_TAG dt " +
                "  join T_DOCUMENT d on d.DOC_ID_C = dt.DOT_IDDOCUMENT_C and d.DOC_DELETEDATE_D is null " +
                "  where dt.DOT_IDTAG_C in (:tagIds) and dt.DOT_DELETEDATE_D is null ");
        if (excludeIds != null) {
            sb.append(excludeDocPredicate("dt.DOT_IDDOCUMENT_C"));
        }
        sb.append("  group by dt.DOT_IDDOCUMENT_C " +
                "  having count(distinct dt.DOT_IDTAG_C) = :tagCount" +
                ") c");
        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("tagIds", tagIds);
        q.setParameter("tagCount", (long) tagIds.size());
        if (excludeIds != null) {
            q.setParameter("excludeTagIds", excludeIds);
        }
        return ((Number) q.getSingleResult()).longValue();
    }

    /**
     * Returns tags that co-occur with any of the given selected tags (OR logic).
     *
     * @param selectedTagIds List of currently selected tag IDs
     * @return Map of tag ID to document count (excludes already-selected tags)
     */
    public Map<String, Long> getCoOccurringTagCountsOr(List<String> selectedTagIds, List<String> targetIdList) {
        return getCoOccurringTagCountsOr(selectedTagIds, targetIdList, null);
    }

    /**
     * Returns tags that co-occur (OR logic) with any of the given selected tags, optionally
     * excluding documents that carry any of the excluded tag IDs.
     *
     * @param selectedTagIds List of currently selected tag IDs
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are excluded from the counts (null/empty = none)
     * @return Map of tag ID to document count (excludes already-selected tags)
     */
    @SuppressWarnings("unchecked")
    public Map<String, Long> getCoOccurringTagCountsOr(List<String> selectedTagIds, List<String> targetIdList, List<String> excludeTagIds) {
        if (selectedTagIds == null || selectedTagIds.isEmpty()) {
            return getTagDocumentCounts(targetIdList, excludeTagIds);
        }
        Query q = coOccurringOrQuery(selectedTagIds, targetIdList, excludeTagIds, false);
        return q == null ? new HashMap<>() : rowsToCountMap(q.getResultList());
    }

    /**
     * Same matching documents as {@link #getCoOccurringTagCountsOr(List, List, List)} (OR logic), but
     * returns which documents carry each tag rather than how many — the selected tags INCLUDED:
     * a selected child's documents still belong to its unselected parent's subtree, so the caller
     * unions first and drops the selected tags from its result afterwards.
     *
     * @param selectedTagIds List of currently selected tag IDs
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are left out (null/empty = none)
     * @return Map of tag ID to document IDs, selected tags included
     */
    @SuppressWarnings("unchecked")
    public Map<String, Set<String>> getCoOccurringTagDocumentIdsOr(List<String> selectedTagIds, List<String> targetIdList, List<String> excludeTagIds) {
        if (selectedTagIds == null || selectedTagIds.isEmpty()) {
            return getTagDocumentIds(targetIdList, excludeTagIds);
        }
        Query q = coOccurringOrQuery(selectedTagIds, targetIdList, excludeTagIds, true);
        return q == null ? new HashMap<>() : rowsToDocumentSets(q.getResultList());
    }

    /**
     * The OR co-occurrence query, or null when no document can qualify.
     */
    private Query coOccurringOrQuery(List<String> selectedTagIds, List<String> targetIdList, List<String> excludeTagIds, boolean pairs) {
        // OR semantics: pivot only on selected tags the caller can see; invisible ones are dropped.
        List<String> visibleSelected = filterVisibleTagIds(selectedTagIds, targetIdList);
        if (visibleSelected.isEmpty()) {
            return null;
        }

        EntityManager em = ThreadLocalContext.get().getEntityManager();
        boolean acl = isAclScoped(targetIdList);
        List<String> excludeIds = visibleExcludeIds(excludeTagIds, targetIdList);
        StringBuilder sb = new StringBuilder(pairs ? PAIR_SELECT : COUNT_SELECT);
        appendFacetBase(sb, acl, excludeIds);
        if (!pairs) {
            sb.append("and dt.DOT_IDTAG_C not in (:selectedTagIds) ");
        }
        sb.append("and dt.DOT_IDDOCUMENT_C in (" +
                "  select dt2.DOT_IDDOCUMENT_C from T_DOCUMENT_TAG dt2 " +
                "  where dt2.DOT_IDTAG_C in (:selectedTagIds) " +
                "  and dt2.DOT_DELETEDATE_D is null " +
                ") ");
        if (!pairs) {
            sb.append(COUNT_GROUP_BY);
        }
        Query q = em.createNativeQuery(sb.toString());
        if (acl) {
            q.setParameter("targetIdList", targetIdList);
        }
        if (excludeIds != null) {
            q.setParameter("excludeTagIds", excludeIds);
        }
        q.setParameter("selectedTagIds", visibleSelected);
        return q;
    }

    /**
     * Returns the full co-occurrence matrix: for every pair of tags
     * that appear together on at least one non-deleted document, the count.
     *
     * @return List of {@link TagCoOccurrence} entries (tagIdA &lt; tagIdB lexicographically to avoid dupes)
     */
    @SuppressWarnings("unchecked")
    public List<TagCoOccurrence> getFullCoOccurrenceMatrix(List<String> targetIdList) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        boolean acl = isAclScoped(targetIdList);
        StringBuilder sb = new StringBuilder(
                "select dt1.DOT_IDTAG_C, dt2.DOT_IDTAG_C, count(distinct dt1.DOT_IDDOCUMENT_C) " +
                "from T_DOCUMENT_TAG dt1 " +
                "join T_DOCUMENT_TAG dt2 on dt1.DOT_IDDOCUMENT_C = dt2.DOT_IDDOCUMENT_C " +
                "  and dt1.DOT_IDTAG_C < dt2.DOT_IDTAG_C " +
                "  and dt2.DOT_DELETEDATE_D is null " +
                "join T_DOCUMENT d on d.DOC_ID_C = dt1.DOT_IDDOCUMENT_C and d.DOC_DELETEDATE_D is null ");
        if (acl) {
            // Both returned tag IDs must be READ-visible to the caller.
            sb.append("left join T_ACL a1 on a1.ACL_TARGETID_C in (:targetIdList) and a1.ACL_SOURCEID_C = dt1.DOT_IDTAG_C and a1.ACL_PERM_C = 'READ' and a1.ACL_DELETEDATE_D is null ");
            sb.append("left join T_ACL a2 on a2.ACL_TARGETID_C in (:targetIdList) and a2.ACL_SOURCEID_C = dt2.DOT_IDTAG_C and a2.ACL_PERM_C = 'READ' and a2.ACL_DELETEDATE_D is null ");
        }
        sb.append("where dt1.DOT_DELETEDATE_D is null ");
        if (acl) {
            sb.append("and a1.ACL_ID_C is not null and a2.ACL_ID_C is not null ");
        }
        sb.append("group by dt1.DOT_IDTAG_C, dt2.DOT_IDTAG_C");
        Query q = em.createNativeQuery(sb.toString());
        if (acl) {
            q.setParameter("targetIdList", targetIdList);
        }
        List<Object[]> rows = q.getResultList();
        List<TagCoOccurrence> result = new ArrayList<>(rows.size());
        for (Object[] row : rows) {
            result.add(new TagCoOccurrence((String) row[0], (String) row[1], ((Number) row[2]).longValue()));
        }
        return result;
    }

    /**
     * Counts documents matching any of the given tags (OR logic).
     *
     * @param tagIds Tag IDs
     * @return Number of matching documents
     */
    public long countDocumentsWithAnyTag(List<String> tagIds, List<String> targetIdList) {
        return countDocumentsWithAnyTag(tagIds, targetIdList, null);
    }

    /**
     * Counts documents matching any of the given tags (OR logic), optionally excluding
     * documents that carry any of the excluded tag IDs.
     *
     * @param tagIds Tag IDs
     * @param targetIdList Caller ACL target list (null/admin = unscoped)
     * @param excludeTagIds Tag IDs whose documents are excluded from the count (null/empty = none)
     * @return Number of matching documents
     */
    public long countDocumentsWithAnyTag(List<String> tagIds, List<String> targetIdList, List<String> excludeTagIds) {
        if (tagIds == null || tagIds.isEmpty()) {
            return 0;
        }
        // OR semantics: count only over selected tags the caller can see.
        List<String> visibleTagIds = filterVisibleTagIds(tagIds, targetIdList);
        if (visibleTagIds.isEmpty()) {
            return 0;
        }
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        List<String> excludeIds = visibleExcludeIds(excludeTagIds, targetIdList);
        StringBuilder sb = new StringBuilder(
                "select count(distinct dt.DOT_IDDOCUMENT_C) from T_DOCUMENT_TAG dt " +
                "join T_DOCUMENT d on d.DOC_ID_C = dt.DOT_IDDOCUMENT_C and d.DOC_DELETEDATE_D is null " +
                "where dt.DOT_IDTAG_C in (:tagIds) and dt.DOT_DELETEDATE_D is null ");
        if (excludeIds != null) {
            sb.append(excludeDocPredicate("dt.DOT_IDDOCUMENT_C"));
        }
        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("tagIds", visibleTagIds);
        if (excludeIds != null) {
            q.setParameter("excludeTagIds", excludeIds);
        }
        return ((Number) q.getSingleResult()).longValue();
    }
}

