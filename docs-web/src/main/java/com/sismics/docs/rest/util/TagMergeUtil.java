package com.sismics.docs.rest.util;

import com.sismics.docs.core.constant.AclType;
import com.sismics.docs.core.constant.AuditLogType;
import com.sismics.docs.core.constant.PermType;
import com.sismics.docs.core.dao.AclDao;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.TagMatchRuleDao;
import com.sismics.docs.core.dao.TagSynonymDao;
import com.sismics.docs.core.dao.criteria.TagCriteria;
import com.sismics.docs.core.dao.dto.AclDto;
import com.sismics.docs.core.dao.dto.TagDto;
import com.sismics.docs.core.exception.InactiveOwnerException;
import com.sismics.docs.core.model.jpa.Acl;
import com.sismics.docs.core.model.jpa.Tag;
import com.sismics.docs.core.util.AuditLogUtil;
import com.sismics.docs.core.util.TagCreationUtil;
import com.sismics.rest.exception.ClientException;
import com.sismics.rest.exception.ForbiddenClientException;
import com.sismics.rest.util.ValidationUtil;
import jakarta.ws.rs.NotFoundException;

import java.text.MessageFormat;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * Merging two or more tags into one (TEEDY-125, the merge idea of #298): every document that
 * carried a source ends up carrying the target, and the sources go away.
 *
 * <p>A merge is the ordinary tag deletion ({@link TagDao#delete}) preceded by moving everything
 * that deletion would otherwise throw away onto the target: the document links, the direct
 * children, the auto-tagging rules, the names (as synonyms, so a search for an old name keeps
 * finding the documents) and the ACLs. The ACLs are UNITED rather than replaced, so nobody who
 * could reach a source's documents through the tag loses that access.</p>
 *
 * <p>All or nothing rests on the request transaction, exactly as {@code deleteSubtree} does:
 * {@code RequestContextFilter} commits only for a 2xx/3xx response. The synonym collision rule
 * is deliberately judged LAST, after the sources are gone, because the state it has to judge is
 * the one the merge leaves — a source's own name is not a collision with the source that is
 * being merged away. A refusal there throws after the writes and the rollback undoes them.</p>
 *
 * <p>Here rather than in the resource for the same reason as {@link TagMaintenanceUtil}: the
 * resource package's dependency on {@code core.dao} is frozen.</p>
 */
public final class TagMergeUtil {
    /**
     * The source list is client-supplied and each entry costs a lock and several statements; a
     * management tree selection never comes near this.
     */
    public static final int MAX_SOURCES = 100;

    private TagMergeUtil() {
    }

    /** One source as the preview names it. */
    public record SourceSummary(String id, String name, int documentCount) {
    }

    /**
     * What a merge did, or would do.
     *
     * @param dryRun True when nothing was written
     * @param targetId The target, or null for a new target in a preview (it does not exist yet)
     * @param targetName The target's name
     * @param targetDocumentCount Documents the caller can see on the target before the merge
     * @param sources The sources, in request order
     * @param documentCount Distinct documents the caller can see on the target after the merge
     * @param synonyms The target's synonyms after the merge
     */
    public record Merge(boolean dryRun, String targetId, String targetName, int targetDocumentCount,
                        List<SourceSummary> sources, int documentCount, List<String> synonyms) {
    }

    /**
     * A request that describes a merge: validated for shape, not yet for the tags it names.
     *
     * @param sources Tags to merge away, in request order
     * @param targetId Existing target, or null when merging into a new tag
     * @param newName Name of the new target, or null when merging into an existing tag
     */
    public record Request(List<String> sources, String targetId, String newName) {
        List<String> involved() {
            List<String> involved = new ArrayList<>(sources);
            if (targetId != null) {
                involved.add(targetId);
            }
            return involved;
        }
    }

    /**
     * Previews or performs a merge.
     *
     * @param sourceIds Tags to merge away
     * @param targetId Existing target, or null when {@code name} is given
     * @param name Name of a new target, or null when {@code targetId} is given
     * @param targetIdList Caller ACL target list
     * @param userId Caller, owner of a new target and author of the audit entries
     * @param dryRun True to only report
     * @return what was (or would be) merged
     * @throws ClientException for a request that does not describe a merge, or a synonym collision
     * @throws NotFoundException when a source or the target does not exist, is deleted, or is not
     *                           writable by the caller
     */
    public static Merge merge(List<String> sourceIds, String targetId, String name,
                              List<String> targetIdList, String userId, boolean dryRun) {
        Request request = validate(sourceIds, targetId, name);
        return dryRun ? preview(request, targetIdList) : execute(request, targetIdList, userId);
    }

    /**
     * Refuses a request that cannot describe a merge, before any tag is looked at.
     *
     * @param sourceIds Raw source parameter
     * @param targetId Raw target parameter
     * @param name Raw name parameter
     * @return the request, normalized
     */
    public static Request validate(List<String> sourceIds, String targetId, String name) {
        List<String> sources = sourceIds == null ? List.of() : sourceIds;
        int blank = 0;
        for (String sourceId : sources) {
            if (sourceId == null || sourceId.isBlank()) {
                blank++;
            }
        }
        // All blank is how a form says "nothing selected"; SOME blank is a malformed list, and
        // merging only the rest would act on a request other than the one sent.
        if (blank == sources.size()) {
            throw new ClientException("TagMergeNoSource", "Choose at least one tag to merge");
        }
        if (blank > 0) {
            throw new ClientException("TagMergeBlankSource", "A tag to merge is empty");
        }
        if (sources.size() > MAX_SOURCES) {
            throw new ClientException("ValidationError", MessageFormat.format(
                    "Too many tags in one merge: at most {0}", String.valueOf(MAX_SOURCES)));
        }
        if (new HashSet<>(sources).size() != sources.size()) {
            throw new ClientException("TagMergeDuplicateSource", "A tag is listed twice among the tags to merge");
        }
        boolean hasTarget = targetId != null && !targetId.isBlank();
        boolean hasName = name != null && !name.isBlank();
        if (hasTarget == hasName) {
            throw new ClientException("TagMergeTargetChoice",
                    "Give either an existing tag to merge into or the name of a new one, not both");
        }
        if (hasTarget && sources.contains(targetId)) {
            throw new ClientException("TagMergeTargetIsSource", "A tag cannot be merged into itself");
        }
        String newName = null;
        if (hasName) {
            newName = ValidationUtil.validateTagName(name);
            newName = ValidationUtil.validateLength(newName, "name", 1, 36, false);
        }
        return new Request(List.copyOf(sources), hasTarget ? targetId : null, newName);
    }

    /**
     * Reports what the merge would do, writing nothing.
     *
     * @param request A validated request
     * @param targetIdList Caller ACL target list
     * @return the preview
     */
    public static Merge preview(Request request, List<String> targetIdList) {
        TagDao tagDao = new TagDao();
        requireLiveAndWritable(tagDao, new AclDao(), request.involved(), targetIdList);
        Tag target = request.targetId() == null ? null : tagDao.getById(request.targetId());
        if (target != null) {
            refuseTargetBelowSource(tagDao, target, new HashSet<>(request.sources()));
        }
        return report(tagDao, request, target, targetIdList, true);
    }

    /**
     * Performs the merge.
     *
     * <p>Locks are taken in the canonical USER -> DOCUMENT -> TAG order: the new target (whose
     * creation locks the owner's user row), then every document linked to a source, then the
     * tags. The documents are locked because a document's tag links have no unique constraint,
     * and every other check-then-insert of a link — the auto-tagging of an uploaded file among
     * them — serializes on the document row; inserting the target link without that lock could
     * commit a second live link for the same tag. The links are read again under the locks, so
     * only what is missing then is inserted.</p>
     *
     * @param request A validated request
     * @param targetIdList Caller ACL target list
     * @param userId Caller
     * @return what was merged
     */
    public static Merge execute(Request request, List<String> targetIdList, String userId) {
        TagDao tagDao = new TagDao();
        AclDao aclDao = new AclDao();
        List<String> involved = request.involved();
        requireLiveAndWritable(tagDao, aclDao, involved, targetIdList);

        String targetId = request.targetId();
        if (request.newName() != null) {
            targetId = createTarget(tagDao, request.newName(), request.sources().get(0), userId);
        }

        Set<String> lockedDocuments = new TreeSet<>(lockAffectedDocuments(request.sources()));

        // Ascending id order, the order every multi-tag locker uses, so two merges sharing a tag
        // queue up rather than deadlock. A real FOR UPDATE (see TagDao#lockForMerge): it is what
        // stops a new link to a source from committing until the merge ends, which the final
        // document scan below relies on. Existence, liveness and WRITE are then re-checked under
        // the lock: a concurrent delete or revoke that committed since the first check is seen now.
        tagDao.lockForMerge(new TreeSet<>(involved));
        requireLiveAndWritable(tagDao, aclDao, involved, targetIdList);

        // With the sources locked FOR UPDATE no new link to them can be inserted, so this read is
        // final. A document linked in the short gap before the tag locks is locked now, out of the
        // canonical order; the worst a concurrent tagger can make of that is a deadlock, which the
        // database resolves by failing one of the two requests.
        DocumentDao documentDao = new DocumentDao();
        for (String documentId : tagDao.findDocumentIdsLinkedTo(request.sources())) {
            if (lockedDocuments.add(documentId)) {
                documentDao.lockByIdForUpdate(documentId);
            }
        }

        Tag target = tagDao.getById(targetId);
        refuseTargetBelowSource(tagDao, target, new HashSet<>(request.sources()));
        Merge merge = report(tagDao, request, target, targetIdList, false);
        apply(tagDao, aclDao, request.sources(), target, merge.synonyms(), targetIdList, userId);
        return merge;
    }

    /**
     * Locks, in ascending id order, every document that holds a link to one of the sources —
     * a live link, or one the trash soft-deleted with its document.
     *
     * @param sourceIds Tags being merged away
     * @return the ids of the documents locked, ascending
     */
    public static List<String> lockAffectedDocuments(List<String> sourceIds) {
        List<String> documentIds = new ArrayList<>(new TreeSet<>(new TagDao().findDocumentIdsLinkedTo(sourceIds)));
        DocumentDao documentDao = new DocumentDao();
        for (String documentId : documentIds) {
            documentDao.lockByIdForUpdate(documentId);
        }
        return documentIds;
    }

    private static Merge report(TagDao tagDao, Request request, Tag target, List<String> targetIdList,
                                boolean dryRun) {
        String targetName = target == null ? request.newName() : target.getName();
        Map<String, Set<String>> documentsByTag = tagDao.getTagDocumentIds(targetIdList, null);
        Set<String> documents = new HashSet<>();
        int targetDocumentCount = 0;
        if (target != null && documentsByTag.containsKey(target.getId())) {
            documents.addAll(documentsByTag.get(target.getId()));
            targetDocumentCount = documents.size();
        }
        TagSynonymDao synonymDao = new TagSynonymDao();
        List<String> carried = new ArrayList<>(target == null ? List.of() : synonymDao.findByTagId(target.getId()));
        List<SourceSummary> summaries = new ArrayList<>();
        for (String sourceId : request.sources()) {
            Tag source = tagDao.getById(sourceId);
            Set<String> sourceDocuments = documentsByTag.getOrDefault(sourceId, Set.of());
            documents.addAll(sourceDocuments);
            summaries.add(new SourceSummary(sourceId, source.getName(), sourceDocuments.size()));
            carried.add(source.getName());
            carried.addAll(synonymDao.findByTagId(sourceId));
        }
        return new Merge(dryRun, target == null ? null : target.getId(), targetName, targetDocumentCount,
                summaries, documents.size(), targetSynonyms(targetName, carried));
    }

    /**
     * The target's synonyms after the merge: its own, then each source's name and synonyms, one
     * spelling per word. A word equal to the target's NAME is dropped rather than refused — it is
     * the very name the merge is consolidating onto, so it is redundant, not a conflict. Folded
     * per character, as {@link TagSynonymUtil#checkCollisions} folds.
     *
     * @param targetName The target's name
     * @param carried Every candidate, in priority order
     * @return the synonyms to store
     */
    static List<String> targetSynonyms(String targetName, List<String> carried) {
        Set<String> seen = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        seen.add(targetName);
        List<String> synonyms = new ArrayList<>();
        for (String word : carried) {
            if (word != null && !word.isEmpty() && seen.add(word)) {
                synonyms.add(word);
            }
        }
        return synonyms;
    }

    private static void apply(TagDao tagDao, AclDao aclDao, List<String> sources, Tag target,
                              List<String> synonyms, List<String> targetIdList, String userId) {
        TagMatchRuleDao ruleDao = new TagMatchRuleDao();
        String targetId = target.getId();
        for (String sourceId : sources) {
            tagDao.linkDocumentsOfTag(sourceId, targetId);
            tagDao.repointTrashedLinks(sourceId, targetId);
            tagDao.reparentChildren(sourceId, targetId);
            ruleDao.repointTag(sourceId, targetId);
            uniteAcls(aclDao, sourceId, targetId, userId);
        }
        for (String sourceId : sources) {
            tagDao.delete(sourceId, userId);
        }
        TagSynonymUtil.checkCollisions(target.getName(), synonyms, targetId, targetIdList);
        TagSynonymUtil.store(targetId, synonyms);
        AuditLogUtil.create(target, AuditLogType.UPDATE, userId);
    }

    /**
     * Copies each of a source's ACLs onto the target unless the target already holds that same
     * permission for that same holder. Group grants are USER-type rows whose target is the group
     * id, so they are covered by the same pass.
     */
    private static void uniteAcls(AclDao aclDao, String sourceId, String targetId, String userId) {
        for (AclDto aclDto : aclDao.getBySourceId(sourceId, AclType.USER)) {
            if (aclDao.hasDirectUserAcl(targetId, aclDto.getPerm(), aclDto.getTargetId())) {
                continue;
            }
            Acl acl = new Acl();
            acl.setPerm(aclDto.getPerm());
            acl.setType(AclType.USER);
            acl.setSourceId(targetId);
            acl.setTargetId(aclDto.getTargetId());
            aclDao.create(acl, userId);
        }
    }

    /**
     * Refuses a target that sits inside a source's subtree: the source's children would move
     * under the target, and one of them is the target's own ancestor.
     */
    private static void refuseTargetBelowSource(TagDao tagDao, Tag target, Set<String> sources) {
        Set<String> seen = new HashSet<>();
        String cursor = target.getParentId();
        while (cursor != null && seen.add(cursor)) {
            if (sources.contains(cursor)) {
                throw new ClientException("TagMergeTargetInSubtree",
                        "The tag to merge into is inside the subtree of a tag being merged");
            }
            Tag parent = tagDao.getById(cursor);
            cursor = parent == null || parent.getDeleteDate() != null ? null : parent.getParentId();
        }
    }

    /**
     * Answers a tag that does not exist, is deleted, or is not writable by the caller the way the
     * single-tag delete does — not found — so a merge request cannot tell the three apart. The
     * existence check is separate from the ACL check because an administrator's ACL check passes
     * for any id, and because an ACL row can belong to a document as well as to a tag. It reads
     * through a query rather than loading the entity, so the row lock taken later loads it fresh.
     */
    private static void requireLiveAndWritable(TagDao tagDao, AclDao aclDao, List<String> tagIds,
                                               List<String> targetIdList) {
        for (String tagId : tagIds) {
            if (liveTag(tagDao, tagId) == null
                    || !aclDao.checkPermission(tagId, PermType.WRITE, targetIdList)) {
                throw new NotFoundException();
            }
        }
    }

    private static TagDto liveTag(TagDao tagDao, String tagId) {
        List<TagDto> found = tagDao.findByCriteria(new TagCriteria().setId(tagId), null);
        return found.isEmpty() ? null : found.get(0);
    }

    /**
     * Creates a new target for the caller, coloured like the first source so it does not start
     * out as an arbitrary colour nobody chose. It sits at the root and carries no icon.
     */
    private static String createTarget(TagDao tagDao, String name, String firstSourceId, String userId) {
        Tag tag = new Tag();
        tag.setName(name);
        tag.setColor(liveTag(tagDao, firstSourceId).getColor());
        tag.setUserId(userId);
        try {
            return TagCreationUtil.createTag(tag, userId);
        } catch (InactiveOwnerException e) {
            throw new ForbiddenClientException();
        }
    }
}
