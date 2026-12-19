package com.sismics.docs.application.documenttype;

/**
 * A document type cannot be deleted because documents use it.
 */
public class DocumentTypeInUseException extends RuntimeException {
    private static final long serialVersionUID = 1L;

    private final long count;

    /**
     * @param count Number of documents using the type, trashed ones included
     */
    public DocumentTypeInUseException(long count) {
        this.count = count;
    }

    /**
     * @return Number of documents using the type, trashed ones included
     */
    public long getCount() {
        return count;
    }
}
