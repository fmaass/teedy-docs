package com.sismics.docs.application.documenttype;

/**
 * Another document type already has the name, ignoring case.
 */
public class DocumentTypeNameTakenException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    /**
     * @param name Name that is taken
     */
    public DocumentTypeNameTakenException(String name) {
        super("A document type with this name already exists: " + name);
    }
}
