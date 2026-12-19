package com.sismics.docs.application.documenttype;

/**
 * A document type names a metadata definition that does not exist or was deleted.
 */
public class UnknownMetadataException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    /**
     * @param metadataId Id that matches no definition
     */
    public UnknownMetadataException(String metadataId) {
        super("Metadata not found: " + metadataId);
    }
}
