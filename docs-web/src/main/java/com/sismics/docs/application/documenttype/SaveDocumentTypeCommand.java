package com.sismics.docs.application.documenttype;

import java.util.List;

/**
 * The values to store on a new or an existing document type. A null {@code order} or {@code metadata} and
 * a false {@code iconProvided} mean that the caller said nothing about that value: an existing type keeps
 * it, and a new type goes last, without an icon and without metadata.
 *
 * @param name         Name
 * @param iconProvided True if the icon is to be written
 * @param icon         Validated icon reference, or null for no icon
 * @param order        Position in the list of types, or null
 * @param metadata     Metadata definitions in their order, or null
 * @param actorUserId  Acting user id
 */
public record SaveDocumentTypeCommand(
        String name,
        boolean iconProvided,
        String icon,
        Integer order,
        List<DocumentTypeView.Field> metadata,
        String actorUserId) {
}
