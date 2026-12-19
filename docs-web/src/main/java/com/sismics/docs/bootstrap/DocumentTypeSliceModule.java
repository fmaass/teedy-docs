package com.sismics.docs.bootstrap;

import com.sismics.docs.application.document.UnitOfWork;
import com.sismics.docs.application.documenttype.DocumentTypeHandler;
import com.sismics.docs.infrastructure.persistence.JpaDocumentTypeRepository;
import com.sismics.docs.infrastructure.persistence.JpaTransactionRunner;

/**
 * Plain-Java composition root for the document type slice, wired once like {@link DocumentSliceModule}
 * and, like it, free of any per-context state.
 */
public final class DocumentTypeSliceModule {
    private static final DocumentTypeSliceModule INSTANCE = new DocumentTypeSliceModule();

    private final UnitOfWork unitOfWork = new JpaTransactionRunner();
    private final DocumentTypeHandler documentTypeHandler = new DocumentTypeHandler(new JpaDocumentTypeRepository());

    private DocumentTypeSliceModule() {
    }

    /**
     * @return The single wired module instance
     */
    public static DocumentTypeSliceModule get() {
        return INSTANCE;
    }

    public UnitOfWork unitOfWork() {
        return unitOfWork;
    }

    public DocumentTypeHandler documentTypeHandler() {
        return documentTypeHandler;
    }
}
