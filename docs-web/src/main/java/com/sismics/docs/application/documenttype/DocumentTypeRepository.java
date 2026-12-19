package com.sismics.docs.application.documenttype;

import java.util.List;

/**
 * Storage of document types. Every method runs in the caller's transaction.
 */
public interface DocumentTypeRepository {
    /**
     * @return All types in their order
     */
    List<DocumentTypeView> findAll();

    /**
     * @param metadataId Metadata definition id
     * @return True if the definition exists and is not deleted
     */
    boolean isActiveMetadata(String metadataId);

    /**
     * @param name     Name
     * @param exceptId Id of the type that may keep the name, or null
     * @return True if another type has the name, ignoring case
     */
    boolean isNameTaken(String name, String exceptId);

    /**
     * @param command Values to store
     * @return Id of the new type
     */
    String create(SaveDocumentTypeCommand command);

    /**
     * @param id      Document type id
     * @param command Values to store
     * @throws DocumentTypeNotFoundException if there is no such type
     */
    void update(String id, SaveDocumentTypeCommand command);

    /**
     * Deletes a type unless a document uses it.
     *
     * @param id          Document type id
     * @param actorUserId Acting user id
     * @return Number of documents using the type, trashed ones included; zero when it was deleted
     * @throws DocumentTypeNotFoundException if there is no such type
     */
    long delete(String id, String actorUserId);
}
