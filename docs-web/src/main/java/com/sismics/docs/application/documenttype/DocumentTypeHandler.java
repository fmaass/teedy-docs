package com.sismics.docs.application.documenttype;

import java.util.List;

/**
 * Reads and maintains document types. The caller is responsible for checking the administrator function
 * before any change.
 */
public class DocumentTypeHandler {
    private final DocumentTypeRepository repository;

    public DocumentTypeHandler(DocumentTypeRepository repository) {
        this.repository = repository;
    }

    /**
     * @return All types in their order
     */
    public List<DocumentTypeView> list() {
        return repository.findAll();
    }

    /**
     * @param command Values to store
     * @return Id of the new type
     * @throws DocumentTypeNameTakenException if another type has the name
     * @throws UnknownMetadataException       if a metadata definition does not exist
     */
    public String create(SaveDocumentTypeCommand command) {
        check(command, null);
        return repository.create(command);
    }

    /**
     * @param id      Document type id
     * @param command Values to store
     * @throws DocumentTypeNotFoundException  if there is no such type
     * @throws DocumentTypeNameTakenException if another type has the name
     * @throws UnknownMetadataException       if a metadata definition does not exist
     */
    public void update(String id, SaveDocumentTypeCommand command) {
        check(command, id);
        repository.update(id, command);
    }

    /**
     * @param id          Document type id
     * @param actorUserId Acting user id
     * @throws DocumentTypeNotFoundException if there is no such type
     * @throws DocumentTypeInUseException    if a document uses the type
     */
    public void delete(String id, String actorUserId) {
        long count = repository.delete(id, actorUserId);
        if (count > 0) {
            throw new DocumentTypeInUseException(count);
        }
    }

    private void check(SaveDocumentTypeCommand command, String id) {
        if (repository.isNameTaken(command.name(), id)) {
            throw new DocumentTypeNameTakenException(command.name());
        }
        if (command.metadata() == null) {
            return;
        }
        for (DocumentTypeView.Field field : command.metadata()) {
            if (!repository.isActiveMetadata(field.metadataId())) {
                throw new UnknownMetadataException(field.metadataId());
            }
        }
    }
}
