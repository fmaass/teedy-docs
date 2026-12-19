package com.sismics.docs.application.documenttype;

import java.util.List;

/**
 * A document type as read by callers.
 *
 * @param id       Document type id
 * @param name     Name
 * @param icon     Icon reference in the format of a tag icon, or null
 * @param order    Position in the list of types
 * @param metadata Metadata definitions of the type, in their order
 */
public record DocumentTypeView(String id, String name, String icon, int order, List<Field> metadata) {
    /**
     * A metadata definition as used by a type.
     *
     * @param metadataId Metadata definition id
     * @param required   True if the interface asks for a value
     */
    public record Field(String metadataId, boolean required) {
    }
}
