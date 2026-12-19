package com.sismics.docs.core.model.jpa;

import com.google.common.base.MoreObjects;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/**
 * Link between a document type and one of its metadata definitions.
 */
@Entity
@Table(name = "T_DOCUMENT_TYPE_METADATA")
public class DocumentTypeMetadata {
    /**
     * Link ID.
     */
    @Id
    @Column(name = "DTM_ID_C", length = 36)
    private String id;

    /**
     * Document type ID.
     */
    @Column(name = "DTM_IDTYPE_C", length = 36, nullable = false)
    private String documentTypeId;

    /**
     * Metadata definition ID.
     */
    @Column(name = "DTM_IDMETADATA_C", length = 36, nullable = false)
    private String metadataId;

    /**
     * True if the interface asks for a value.
     */
    @Column(name = "DTM_REQUIRED_B", nullable = false)
    private boolean required;

    /**
     * Position within the type.
     */
    @Column(name = "DTM_ORDER_N", nullable = false)
    private int order;

    public String getId() {
        return id;
    }

    public DocumentTypeMetadata setId(String id) {
        this.id = id;
        return this;
    }

    public String getDocumentTypeId() {
        return documentTypeId;
    }

    public DocumentTypeMetadata setDocumentTypeId(String documentTypeId) {
        this.documentTypeId = documentTypeId;
        return this;
    }

    public String getMetadataId() {
        return metadataId;
    }

    public DocumentTypeMetadata setMetadataId(String metadataId) {
        this.metadataId = metadataId;
        return this;
    }

    public boolean isRequired() {
        return required;
    }

    public DocumentTypeMetadata setRequired(boolean required) {
        this.required = required;
        return this;
    }

    public int getOrder() {
        return order;
    }

    public DocumentTypeMetadata setOrder(int order) {
        this.order = order;
        return this;
    }

    @Override
    public String toString() {
        return MoreObjects.toStringHelper(this)
                .add("id", id)
                .add("documentTypeId", documentTypeId)
                .add("metadataId", metadataId)
                .add("required", required)
                .add("order", order)
                .toString();
    }
}
