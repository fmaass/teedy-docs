package com.sismics.docs.infrastructure.persistence;

import com.sismics.docs.application.document.ClearDocumentCoverCommand;
import com.sismics.docs.application.document.Clock;
import com.sismics.docs.application.document.DocumentFileAccessException;
import com.sismics.docs.application.document.DocumentNotFoundException;
import com.sismics.docs.application.document.DocumentRepository;
import com.sismics.docs.application.document.DocumentValidationException;
import com.sismics.docs.application.document.DocumentView;
import com.sismics.docs.application.document.DuplicateDocumentCommand;
import com.sismics.docs.application.document.DocumentView.AclView;
import com.sismics.docs.application.document.DocumentView.ContributorView;
import com.sismics.docs.application.document.DocumentView.FileView;
import com.sismics.docs.application.document.DocumentView.InheritedAclView;
import com.sismics.docs.application.document.DocumentView.MetadataView;
import com.sismics.docs.application.document.DocumentView.RelationView;
import com.sismics.docs.application.document.DocumentView.RouteStepView;
import com.sismics.docs.application.document.DocumentView.TagView;
import com.sismics.docs.application.document.GetDocumentQuery;
import com.sismics.docs.application.document.SetDocumentCoverCommand;
import com.sismics.docs.application.document.SwapDocumentRelationCommand;
import com.sismics.docs.application.document.UpdateDocumentCommand;
import com.sismics.docs.core.constant.AclType;
import com.sismics.docs.core.constant.PermType;
import com.sismics.docs.core.dao.AclDao;
import com.sismics.docs.core.dao.ContributorDao;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.DocumentMetadataDao;
import com.sismics.docs.core.dao.FavoriteDao;
import com.sismics.docs.core.dao.FileDao;
import com.sismics.docs.core.dao.MetadataDao;
import com.sismics.docs.core.dao.RelationDao;
import com.sismics.docs.core.dao.RouteStepDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.dao.criteria.MetadataCriteria;
import com.sismics.docs.core.dao.criteria.TagCriteria;
import com.sismics.docs.core.dao.dto.AclDto;
import com.sismics.docs.core.dao.dto.ContributorDto;
import com.sismics.docs.core.dao.dto.DocumentDto;
import com.sismics.docs.core.dao.dto.DocumentMetadataDto;
import com.sismics.docs.core.dao.dto.MetadataDto;
import com.sismics.docs.core.dao.dto.RelationDto;
import com.sismics.docs.core.dao.dto.RouteStepDto;
import com.sismics.docs.core.dao.dto.TagDto;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.File;
import com.sismics.docs.core.service.DocumentDuplicationService;
import com.sismics.docs.core.util.DescriptionSanitizer;
import com.sismics.docs.core.util.DirectoryUtil;
import com.sismics.docs.core.util.FileUtil;
import com.sismics.docs.core.util.MetadataUtil;
import com.sismics.docs.core.util.ShareExpiry;
import com.sismics.docs.core.util.jpa.SortCriteria;

import java.io.IOException;
import java.nio.file.Files;
import java.text.MessageFormat;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * Persistence adapter for the document slice. It delegates to the existing DAOs and reproduces the
 * legacy resource's read shape as plain {@link DocumentView} records and its POST mutation semantics
 * — deliberately WITHOUT the JSON-facing legacy utilities (AclUtil/MetadataUtil.addMetadata/RestUtil/
 * RouteStepDto.toJson), which build JSON directly: the edge mapper owns JSON, and the golden corpus
 * guards the reproduction against drift. DAO construction is confined here, the one package the
 * design permits it in.
 */
public class JpaDocumentRepository implements DocumentRepository {

    private final Clock clock;

    public JpaDocumentRepository(Clock clock) {
        this.clock = clock;
    }

    @Override
    public Optional<DocumentView> load(GetDocumentQuery query) {
        String documentId = query.id();
        boolean anonymous = query.anonymous();

        DocumentDto documentDto = new DocumentDao().getDocument(documentId, PermType.READ, query.readTargetIds());
        if (documentDto == null) {
            return Optional.empty();
        }

        // Tags: none for the anonymous share principal; otherwise the caller's visible tags on this
        // document. Keep the tag DTO list to drive inherited_acls (present-but-possibly-empty for an
        // authenticated caller, OMITTED for anonymous).
        List<TagDto> tagDtoList = null;
        List<TagView> tags;
        if (anonymous) {
            tags = List.of();
        } else {
            tagDtoList = new TagDao().findByCriteria(
                    new TagCriteria()
                            .setTargetIdList(query.userTargetIds())
                            .setDocumentId(documentId),
                    new SortCriteria(1, true));
            tags = new ArrayList<>();
            for (TagDto tagDto : tagDtoList) {
                tags.add(new TagView(tagDto.getId(), tagDto.getName(), tagDto.getColor(), tagDto.getIcon()));
            }
        }

        // Direct ACLs + the writable flag (the WRITE check against the READ target set, so a share
        // WRITE ACL can make it true). Which share entries the caller is shown is judged on their own
        // targets instead, so that a share can never reveal another one.
        AclDao aclDao = new AclDao();
        List<AclView> acls = new ArrayList<>();
        for (AclDto aclDto : aclDao.getVisibleBySourceId(documentId, AclType.USER,
                query.userTargetIds(), query.shareId())) {
            LocalDate expiryDate = aclDto.getShareExpiryDate();
            acls.add(new AclView(aclDto.getPerm().name(), aclDto.getTargetId(),
                    aclDto.getTargetName(), aclDto.getTargetType(),
                    expiryDate == null ? null : expiryDate.toString(),
                    expiryDate == null ? null : ShareExpiry.isExpired(expiryDate)));
        }
        boolean writable = aclDao.checkPermission(documentId, PermType.WRITE, query.readTargetIds());

        // Inherited ACLs: the USER ACLs of each visible tag. OMITTED for anonymous.
        Optional<List<InheritedAclView>> inheritedAcls;
        if (tagDtoList != null) {
            List<InheritedAclView> inherited = new ArrayList<>();
            for (TagDto tagDto : tagDtoList) {
                for (AclDto aclDto : aclDao.getVisibleBySourceId(tagDto.getId(), AclType.USER,
                        query.userTargetIds(), query.shareId())) {
                    inherited.add(new InheritedAclView(aclDto.getPerm().name(), tagDto.getId(),
                            tagDto.getName(), tagDto.getColor(), aclDto.getTargetId(),
                            aclDto.getTargetName(), aclDto.getTargetType()));
                }
            }
            inheritedAcls = Optional.of(inherited);
        } else {
            inheritedAcls = Optional.empty();
        }

        // Contributors.
        List<ContributorView> contributors = new ArrayList<>();
        for (ContributorDto contributorDto : new ContributorDao().getByDocumentId(documentId)) {
            contributors.add(new ContributorView(contributorDto.getUsername(), contributorDto.getEmail()));
        }

        // Outgoing/incoming relations — only those the caller may READ. A related document the caller
        // cannot see must not leak its title through the relation list (#140).
        List<RelationView> relations = new ArrayList<>();
        for (RelationDto relationDto : new RelationDao().getByDocumentId(documentId)) {
            if (aclDao.checkPermission(relationDto.getId(), PermType.READ, query.readTargetIds())) {
                relations.add(new RelationView(relationDto.getId(), relationDto.getTitle(), relationDto.isSource(),
                        relationDto.getCreateTimestamp()));
            }
        }

        // Current route step: OMITTED unless one exists AND the caller is not anonymous.
        Optional<RouteStepView> routeStep;
        RouteStepDto routeStepDto = new RouteStepDao().getCurrentStep(documentId);
        if (routeStepDto != null && !anonymous) {
            boolean transitionable = query.userTargetIds().contains(routeStepDto.getTargetId());
            routeStep = Optional.of(new RouteStepView(routeStepDto.getId(), routeStepDto.getName(),
                    routeStepDto.getType().name(), routeStepDto.getComment(),
                    routeStepDto.getEndDateTimestamp(), routeStepDto.getValidatorUserName(),
                    routeStepDto.getTargetId(), routeStepDto.getTargetName(), routeStepDto.getTargetType(),
                    routeStepDto.getTransition(), transitionable));
        } else {
            routeStep = Optional.empty();
        }

        List<MetadataView> metadata = loadMetadata(documentId);

        boolean favorite = !anonymous
                && new FavoriteDao().getByUserAndDocument(query.userId(), documentId) != null;

        // Files: OMITTED unless files=true.
        Optional<List<FileView>> files;
        if (query.includeFiles()) {
            List<File> documentFiles = new FileDao().getByDocumentsIds(Collections.singleton(documentId));
            // Resolve every file's current-version uploader (creator) in one batched lookup.
            Set<String> fileUserIds = new HashSet<>();
            for (File file : documentFiles) {
                fileUserIds.add(file.getUserId());
            }
            Map<String, String> creatorsByUserId = new UserDao().getUsernamesByIds(fileUserIds);
            List<FileView> fileViews = new ArrayList<>();
            for (File file : documentFiles) {
                fileViews.add(toFileView(file, creatorsByUserId.get(file.getUserId())));
            }
            files = Optional.of(fileViews);
        } else {
            files = Optional.empty();
        }

        return Optional.of(new DocumentView(
                documentDto.getCreateTimestamp(),
                documentDto.getDescription(),
                documentDto.getFileId(),
                documentDto.getIdFileCover(),
                documentDto.getFileRotation(),
                documentDto.getId(),
                documentDto.getLanguage(),
                documentDto.getShared(),
                documentDto.getTitle(),
                documentDto.getUpdateTimestamp(),
                documentDto.getCreator(),
                documentDto.getCoverage(),
                documentDto.getFormat(),
                documentDto.getIdentifier(),
                documentDto.getPublisher(),
                documentDto.getRights(),
                documentDto.getSource(),
                documentDto.getSubject(),
                documentDto.getType(),
                documentDto.getFileCount(),
                tags,
                acls,
                writable,
                inheritedAcls,
                contributors,
                relations,
                routeStep,
                metadata,
                favorite,
                files));
    }

    /**
     * Enumerates EVERY metadata definition (sorted by name) with this document's value, if any. The
     * raw string value and its type are carried; the edge mapper renders the typed JSON value.
     */
    private List<MetadataView> loadMetadata(String documentId) {
        List<MetadataDto> definitions = new MetadataDao().findByCriteria(new MetadataCriteria(), new SortCriteria(1, true));
        List<DocumentMetadataDto> values = new DocumentMetadataDao().getByDocumentId(documentId);
        List<MetadataView> metadata = new ArrayList<>();
        for (MetadataDto definition : definitions) {
            Optional<String> value = Optional.empty();
            for (DocumentMetadataDto documentMetadataDto : values) {
                if (documentMetadataDto.getMetadataId().equals(definition.getId())
                        && documentMetadataDto.getValue() != null) {
                    value = Optional.of(documentMetadataDto.getValue());
                    break;
                }
            }
            metadata.add(new MetadataView(definition.getId(), definition.getName(), definition.getType(),
                    Optional.ofNullable(definition.getVocabulary()), value));
        }
        return metadata;
    }

    /**
     * Reproduces {@code RestUtil.fileToJsonObjectBuilder}'s size resolution: a legacy UNKNOWN_SIZE row
     * falls back to the physical on-disk size, and an I/O failure there surfaces as the 500 FileError.
     */
    private FileView toFileView(File file, String creator) {
        long size;
        if (File.UNKNOWN_SIZE.equals(file.getSize())) {
            try {
                size = Files.size(DirectoryUtil.getStorageDirectory().resolve(file.getId()));
            } catch (IOException e) {
                throw new DocumentFileAccessException("Unable to get the size of " + file.getId(), e);
            }
        } else {
            size = file.getSize();
        }
        return new FileView(file.getId(), FileUtil.isProcessingFile(file.getId()), file.getName(),
                file.getVersion(), file.getMimeType(), file.getDocumentId(),
                file.getCreateDate().getTime(), file.getRotation(), size, creator);
    }

    @Override
    public void update(UpdateDocumentCommand command) {
        DocumentDao documentDao = new DocumentDao();
        // The whole row is written back below, so a partial save reads it under a lock: otherwise it
        // would also write back the old values of fields that an overlapping save has just changed.
        Document document = command.partial()
                ? documentDao.getActiveByIdForUpdate(command.id())
                : documentDao.getById(command.id());
        if (document == null) {
            throw new DocumentNotFoundException();
        }

        // A scalar is applied only when it was submitted (a null value means "preserve", matching the
        // legacy post-validation signal). The edge requires title and language unless the save is partial.
        if (command.title() != null) {
            document.setTitle(command.title());
        }
        if (command.language() != null) {
            document.setLanguage(command.language());
        }
        boolean descriptionNamed = command.description() != null || command.clearedFields().contains("description");
        if (descriptionNamed) {
            // Null when cleared. The edge already sanitized; re-sanitizing at this entity writer is
            // idempotent and keeps the stored-XSS chokepoint intrinsic to every Document description write.
            document.setDescription(DescriptionSanitizer.sanitize(command.description()));
        }
        if (command.subject() != null) {
            document.setSubject(command.subject());
        }
        if (command.identifier() != null) {
            document.setIdentifier(command.identifier());
        }
        if (command.publisher() != null) {
            document.setPublisher(command.publisher());
        }
        if (command.format() != null) {
            document.setFormat(command.format());
        }
        if (command.source() != null) {
            document.setSource(command.source());
        }
        if (command.type() != null) {
            document.setType(command.type());
        }
        if (command.coverage() != null) {
            document.setCoverage(command.coverage());
        }
        if (command.rights() != null) {
            document.setRights(command.rights());
        }
        if (command.createDatePresent()) {
            // An empty create_date resets it to now; a valid one uses the parsed value.
            document.setCreateDate(command.createDate() != null ? command.createDate() : clock.now());
        }

        for (String field : command.clearedFields()) {
            clearField(document, field);
        }

        documentDao.update(document, command.actorUserId(), !command.partial() || descriptionNamed);

        if (command.applyTags()) {
            updateTagList(command.id(), command.tagIds(), command.writeTargetIds());
        }
        if (command.applyRelations()) {
            updateRelationList(command.id(), command.relationIds());
        }
        if (command.partial()) {
            try {
                MetadataUtil.mergeMetadata(command.id(), command.metadataIdList(), command.metadataValueList(),
                        command.clearedMetadataIds());
            } catch (Exception e) {
                throw new DocumentValidationException("ValidationError", e.getMessage());
            }
        } else if (command.metadataIdPresent()) {
            try {
                MetadataUtil.updateMetadata(command.id(), command.metadataIdList(), command.metadataValueList());
            } catch (Exception e) {
                throw new DocumentValidationException("ValidationError", e.getMessage());
            }
        } else if (command.metadataReset()) {
            MetadataUtil.clearMetadata(command.id());
        }
    }

    private static void clearField(Document document, String field) {
        switch (field) {
            case "subject" -> document.setSubject(null);
            case "identifier" -> document.setIdentifier(null);
            case "publisher" -> document.setPublisher(null);
            case "format" -> document.setFormat(null);
            case "source" -> document.setSource(null);
            case "type" -> document.setType(null);
            case "coverage" -> document.setCoverage(null);
            case "rights" -> document.setRights(null);
            case "description", "tags", "relations" -> {
                // The description goes through the sanitized write above, links through their empty list.
            }
            default -> throw new IllegalArgumentException("Not a clearable document field: " + field);
        }
    }

    @Override
    public String duplicate(DuplicateDocumentCommand command) {
        try {
            return DocumentDuplicationService.duplicate(
                    command.sourceId(), command.actorUserId(), command.readTargetIds());
        } catch (IOException e) {
            // The core service cannot reference the slice's exception types, so it signals its
            // client-visible outcomes by message; translate them at this boundary.
            if ("QuotaReached".equals(e.getMessage())) {
                throw new DocumentValidationException("QuotaReached", e.getMessage());
            }
            if ("SourceNotFound".equals(e.getMessage())) {
                throw new DocumentNotFoundException();
            }
            throw new DocumentFileAccessException("Unable to duplicate the document", e);
        } catch (RuntimeException e) {
            throw e;
        } catch (Exception e) {
            throw new DocumentFileAccessException("Unable to duplicate the document", e);
        }
    }

    /**
     * Replaces the document's tag links within the caller's visible tag set: every submitted id must
     * be visible (else a TagNotFound 400), duplicates collapse, and links to tags invisible to the
     * caller are preserved.
     */
    private void updateTagList(String documentId, List<String> tagList, List<String> targetIdList) {
        TagDao tagDao = new TagDao();
        Set<String> tagSet = new HashSet<>();
        Set<String> visibleTagIdSet = new HashSet<>();
        for (TagDto tagDto : tagDao.findByCriteria(new TagCriteria().setTargetIdList(targetIdList), null)) {
            visibleTagIdSet.add(tagDto.getId());
        }
        for (String tagId : tagList) {
            if (!visibleTagIdSet.contains(tagId)) {
                throw new DocumentValidationException("TagNotFound", MessageFormat.format("Tag not found: {0}", tagId));
            }
            tagSet.add(tagId);
        }
        Set<String> goneTagIdSet = tagDao.updateTagList(documentId, tagSet, visibleTagIdSet);
        if (!goneTagIdSet.isEmpty()) {
            throw new DocumentValidationException("TagNotFound",
                    MessageFormat.format("Tag not found: {0}", goneTagIdSet.iterator().next()));
        }
    }

    /**
     * Replaces the document's OUTGOING relations: unknown or self targets are silently dropped, no ACL
     * check is applied to targets, and duplicates collapse.
     */
    private void updateRelationList(String documentId, List<String> relationList) {
        DocumentDao documentDao = new DocumentDao();
        RelationDao relationDao = new RelationDao();
        Set<String> documentIdSet = new HashSet<>();
        for (String targetDocId : relationList) {
            Document target = documentDao.getById(targetDocId);
            if (target != null && !documentId.equals(targetDocId)) {
                documentIdSet.add(targetDocId);
            }
        }
        relationDao.updateRelationList(documentId, documentIdSet);
    }

    @Override
    public void swapRelation(SwapDocumentRelationCommand command) {
        String documentId = command.documentId();
        String targetDocumentId = command.targetDocumentId();

        // A document is never related to itself (both relation-writing paths drop self-links), so a
        // self-swap has nothing to reverse. Rejecting it here also keeps the lock acquisition below from
        // naming the same row twice.
        if (documentId.equals(targetDocumentId)) {
            throw new DocumentNotFoundException();
        }

        // Lock BOTH document rows FOR UPDATE, in deterministic id order, exactly as FileMoveService does:
        // the reversal reads the relation rows of the pair and then rewrites them, and the ordered pair of
        // locks is what stops a concurrent swap of the SAME pair in the opposite direction from each
        // observing "both directions active" and deleting the other's row (which would leave the documents
        // unrelated). It equally serializes against the single source lock taken by a relation-list
        // reconcile. A row that is absent under the lock is a trashed or purged document: not found.
        DocumentDao documentDao = new DocumentDao();
        String firstId = documentId.compareTo(targetDocumentId) <= 0 ? documentId : targetDocumentId;
        String secondId = firstId.equals(documentId) ? targetDocumentId : documentId;
        if (documentDao.getActiveByIdForUpdate(firstId) == null
                || documentDao.getActiveByIdForUpdate(secondId) == null) {
            throw new DocumentNotFoundException();
        }

        // Read-and-reverse happens entirely under the locks; unrelated documents are a not-found, never a
        // silent 200 that would tell the caller a link exists when it does not.
        if (!new RelationDao().swap(documentId, targetDocumentId)) {
            throw new DocumentNotFoundException();
        }
    }

    @Override
    public void setCover(SetDocumentCoverCommand command) {
        String documentId = command.documentId();
        String fileId = command.fileId();

        // The chosen file must be attached to THIS document (latest version, not deleted). Setting a
        // cover to a file that does not belong to the document is a client error, not a silent no-op.
        boolean attached = new FileDao().getByDocumentId(null, documentId).stream()
                .anyMatch(file -> file.getId().equals(fileId));
        if (!attached) {
            throw new DocumentValidationException("ValidationError", MessageFormat.format("File not found: {0}", fileId));
        }

        // Reconcile the served pointer synchronously in the caller's transaction so an immediate
        // read-back reflects the new cover without waiting for the async event; the row lock inside
        // reconcileServingCover keeps this atomic against concurrent file operations.
        DocumentDao documentDao = new DocumentDao();
        documentDao.updateCoverFileId(documentId, fileId);
        documentDao.reconcileServingCover(documentId);
    }

    @Override
    public void clearCover(ClearDocumentCoverCommand command) {
        // Re-derive the served pointer synchronously in the caller's transaction (under the row lock)
        // so an immediate read-back shows the restored first-file cover.
        DocumentDao documentDao = new DocumentDao();
        documentDao.updateCoverFileId(command.documentId(), null);
        documentDao.reconcileServingCover(command.documentId());
    }
}
