package com.sismics.docs.rest.resource;

import com.sismics.docs.application.documenttype.DocumentTypeHandler;
import com.sismics.docs.application.documenttype.DocumentTypeInUseException;
import com.sismics.docs.application.documenttype.DocumentTypeNameTakenException;
import com.sismics.docs.application.documenttype.DocumentTypeNotFoundException;
import com.sismics.docs.application.documenttype.DocumentTypeView;
import com.sismics.docs.application.documenttype.SaveDocumentTypeCommand;
import com.sismics.docs.application.documenttype.UnknownMetadataException;
import com.sismics.docs.bootstrap.DocumentTypeSliceModule;
import com.sismics.docs.rest.constant.BaseFunction;
import com.sismics.docs.rest.util.TagIconUtil;
import com.sismics.rest.exception.ClientException;
import com.sismics.rest.exception.ForbiddenClientException;
import com.sismics.rest.util.ValidationUtil;

import jakarta.json.Json;
import jakarta.json.JsonArrayBuilder;
import jakarta.json.JsonObjectBuilder;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.FormParam;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.NotFoundException;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.WebApplicationException;
import jakarta.ws.rs.core.Response;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Document type REST resources: the kinds of document an administrator defines, each with its ordered
 * metadata definitions. They are unrelated to the free-text Dublin Core {@code type} of a document.
 */
@Path("/documenttype")
public class DocumentTypeResource extends BaseResource {
    private final DocumentTypeSliceModule module = DocumentTypeSliceModule.get();

    /**
     * Returns all document types.
     *
     * @api {get} /documenttype Get document types
     * @apiName GetDocumentType
     * @apiGroup DocumentType
     * @apiSuccess {Object[]} document_types List of document types, in their order
     * @apiSuccess {String} document_types.id ID
     * @apiSuccess {String} document_types.name Name
     * @apiSuccess {String} document_types.icon Icon (absent when the type has none)
     * @apiSuccess {Number} document_types.order Position in the list
     * @apiSuccess {Object[]} document_types.metadata Metadata definitions of the type, in their order
     * @apiSuccess {String} document_types.metadata.id Metadata ID
     * @apiSuccess {Boolean} document_types.metadata.required True if a value should be asked for (not enforced by the API)
     * @apiError (client) ForbiddenError Access denied
     * @apiPermission user
     * @apiVersion 3.9.0
     *
     * @return Response
     */
    @GET
    public Response list() {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }

        JsonArrayBuilder types = Json.createArrayBuilder();
        for (DocumentTypeView type : module.unitOfWork().query(() -> handler().list())) {
            JsonArrayBuilder metadata = Json.createArrayBuilder();
            for (DocumentTypeView.Field field : type.metadata()) {
                metadata.add(Json.createObjectBuilder()
                        .add("id", field.metadataId())
                        .add("required", field.required()));
            }
            JsonObjectBuilder item = Json.createObjectBuilder()
                    .add("id", type.id())
                    .add("name", type.name())
                    .add("order", type.order())
                    .add("metadata", metadata);
            if (type.icon() != null) {
                item.add("icon", type.icon());
            }
            types.add(item);
        }
        return Response.ok().entity(Json.createObjectBuilder()
                .add("document_types", types).build()).build();
    }

    /**
     * Creates a document type.
     *
     * @api {put} /documenttype Add a document type
     * @apiName PutDocumentType
     * @apiGroup DocumentType
     * @apiParam {String{1..50}} name Name, unique among the types, ignoring case and surrounding spaces
     * @apiParam {String} [icon] Icon: 'emoji:<grapheme>' or 'set:<iconId>'
     * @apiParam {Number} [order] Position in the list, 0 or more (omitted: last)
     * @apiParam {String[]} [metadata_id] Metadata definition IDs, in order
     * @apiParam {String[]} [required_metadata_id] Those of them that are required
     * @apiSuccess {String} id ID
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) AlreadyExistingDocumentType Another type has the name
     * @apiError (client) IconNotFound Icon not in the icon set
     * @apiPermission admin
     * @apiVersion 3.9.0
     *
     * @param name Name
     * @param icon Icon
     * @param order Position
     * @param metadataIds Metadata definition IDs
     * @param requiredMetadataIds Required metadata definition IDs
     * @return Response
     */
    @PUT
    public Response add(
            @FormParam("name") String name,
            @FormParam("icon") String icon,
            @FormParam("order") String order,
            @FormParam("metadata_id") List<String> metadataIds,
            @FormParam("required_metadata_id") List<String> requiredMetadataIds) {
        checkAdmin();
        SaveDocumentTypeCommand command = validate(name, icon, order, metadataIds, requiredMetadataIds);
        try {
            return idResponse(module.unitOfWork().required(() -> handler().create(command)));
        } catch (DocumentTypeNameTakenException e) {
            throw new ClientException("AlreadyExistingDocumentType", e.getMessage());
        } catch (UnknownMetadataException e) {
            throw new ClientException("ValidationError", e.getMessage());
        }
    }

    /**
     * Updates a document type. A parameter that is not sent leaves its value unchanged.
     *
     * @api {post} /documenttype/:id Update a document type
     * @apiName PostDocumentTypeId
     * @apiGroup DocumentType
     * @apiParam {String} id Document type ID
     * @apiParam {String{1..50}} name Name, unique among the types, ignoring case and surrounding spaces
     * @apiParam {String} [icon] Icon: 'emoji:<grapheme>' or 'set:<iconId>' (omitted: unchanged, empty: none)
     * @apiParam {Number} [order] Position in the list, 0 or more (omitted: unchanged)
     * @apiParam {String[]} [metadata_id] Metadata definition IDs, in order; the whole list is replaced
     *                                    (omitted: unchanged, sent once with an empty value: none)
     * @apiParam {String[]} [required_metadata_id] Those of them that are required; needs metadata_id
     * @apiSuccess {String} id ID
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) AlreadyExistingDocumentType Another type has the name
     * @apiError (client) IconNotFound Icon not in the icon set
     * @apiError (client) NotFound Document type not found
     * @apiPermission admin
     * @apiVersion 3.9.0
     *
     * @param id Document type ID
     * @param name Name
     * @param icon Icon
     * @param order Position
     * @param metadataIds Metadata definition IDs
     * @param requiredMetadataIds Required metadata definition IDs
     * @return Response
     */
    @POST
    @Path("{id: [a-z0-9\\-]+}")
    public Response update(
            @PathParam("id") String id,
            @FormParam("name") String name,
            @FormParam("icon") String icon,
            @FormParam("order") String order,
            @FormParam("metadata_id") List<String> metadataIds,
            @FormParam("required_metadata_id") List<String> requiredMetadataIds) {
        checkAdmin();
        SaveDocumentTypeCommand command = validate(name, icon, order, metadataIds, requiredMetadataIds);
        try {
            module.unitOfWork().required(() -> handler().update(id, command));
        } catch (DocumentTypeNotFoundException e) {
            throw new NotFoundException();
        } catch (DocumentTypeNameTakenException e) {
            throw new ClientException("AlreadyExistingDocumentType", e.getMessage());
        } catch (UnknownMetadataException e) {
            throw new ClientException("ValidationError", e.getMessage());
        }
        return idResponse(id);
    }

    /**
     * Deletes a document type that no document uses.
     *
     * @api {delete} /documenttype/:id Delete a document type
     * @apiName DeleteDocumentTypeId
     * @apiGroup DocumentType
     * @apiParam {String} id Document type ID
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) DocumentTypeInUse Documents use the type; count tells how many, trashed ones included
     * @apiError (client) NotFound Document type not found
     * @apiPermission admin
     * @apiVersion 3.9.0
     *
     * @param id Document type ID
     * @return Response
     */
    @DELETE
    @Path("{id: [a-z0-9\\-]+}")
    public Response delete(@PathParam("id") String id) {
        checkAdmin();
        try {
            module.unitOfWork().required(() -> handler().delete(id, principal.getId()));
        } catch (DocumentTypeNotFoundException e) {
            throw new NotFoundException();
        } catch (DocumentTypeInUseException e) {
            // Not a ClientException, which has no room for the count a client needs in its own message
            throw new WebApplicationException(Response.status(Response.Status.BAD_REQUEST)
                    .entity(Json.createObjectBuilder()
                            .add("type", "DocumentTypeInUse")
                            .add("message", "The document type is used by " + e.getCount()
                                    + " document(s), including documents in the trash")
                            .add("count", e.getCount()).build()).build());
        }
        return Response.ok().entity(Json.createObjectBuilder()
                .add("status", "ok").build()).build();
    }

    private DocumentTypeHandler handler() {
        return module.documentTypeHandler();
    }

    private void checkAdmin() {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }
        checkBaseFunction(BaseFunction.ADMIN);
    }

    private static Response idResponse(String id) {
        return Response.ok().entity(Json.createObjectBuilder().add("id", id).build()).build();
    }

    private SaveDocumentTypeCommand validate(String name, String icon, String order,
                                             List<String> metadataIds, List<String> requiredMetadataIds) {
        String validName = ValidationUtil.validateLength(name, "name", 1, 50, false);
        Integer validOrder = null;
        if (order != null) {
            validOrder = ValidationUtil.validateInteger(order, "order");
            ValidationUtil.validateNonNegative(validOrder, "order");
        }
        List<DocumentTypeView.Field> metadata = validateMetadata(metadataIds, requiredMetadataIds);
        return new SaveDocumentTypeCommand(validName, icon != null, TagIconUtil.validateIconReference(icon),
                validOrder, metadata, principal.getId());
    }

    /**
     * Combines the two lists of IDs.
     *
     * @return The fields in order, or null when the caller sent no list
     */
    private static List<DocumentTypeView.Field> validateMetadata(List<String> metadataIds,
                                                                 List<String> requiredMetadataIds) {
        Set<String> required = new HashSet<>(withoutEmpty(requiredMetadataIds));
        Set<String> seen = new HashSet<>();
        List<DocumentTypeView.Field> metadata = new ArrayList<>();
        for (String metadataId : withoutEmpty(metadataIds)) {
            if (!seen.add(metadataId)) {
                throw new ClientException("ValidationError", "metadata_id contains a duplicate: " + metadataId);
            }
            metadata.add(new DocumentTypeView.Field(metadataId, required.contains(metadataId)));
        }
        if (!seen.containsAll(required)) {
            throw new ClientException("ValidationError", "required_metadata_id must also be in metadata_id");
        }
        return metadataIds == null || metadataIds.isEmpty() ? null : metadata;
    }

    /** A form can send an empty list only as a single empty value. */
    private static List<String> withoutEmpty(List<String> values) {
        return values == null ? List.of() : values.stream().filter(value -> !value.isEmpty()).toList();
    }
}
