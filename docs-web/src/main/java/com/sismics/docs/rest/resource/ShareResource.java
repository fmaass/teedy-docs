package com.sismics.docs.rest.resource;


import com.sismics.docs.core.constant.AclTargetType;
import com.sismics.docs.core.constant.AclType;
import com.sismics.docs.core.constant.PermType;
import com.sismics.docs.core.dao.AclDao;
import com.sismics.docs.core.dao.ShareDao;
import com.sismics.docs.core.event.DocumentUpdatedAsyncEvent;
import com.sismics.docs.core.model.jpa.Acl;
import com.sismics.docs.core.model.jpa.Share;
import com.sismics.docs.core.util.CredentialLifecycleUtil;
import com.sismics.docs.core.util.ShareExpiry;
import com.sismics.rest.exception.ClientException;
import com.sismics.rest.exception.ForbiddenClientException;
import com.sismics.rest.util.ValidationUtil;
import com.sismics.util.JsonUtil;
import com.sismics.util.context.ThreadLocalContext;

import jakarta.json.Json;
import jakarta.json.JsonObjectBuilder;
import jakarta.ws.rs.*;
import jakarta.ws.rs.core.Response;
import java.text.MessageFormat;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Share REST resources.
 * 
 * @author bgamard
 */
@Path("/share")
public class ShareResource extends BaseResource {
    /**
     * Add a share to a document.
     *
     * @api {put} /share Share a document
     * @apiName PutShare
     * @apiGroup Share
     * @apiParam {String} id Document ID
     * @apiParam {String} name Share name
     * @apiParam {String} [expiry_date] Last day on which the link works, as yyyy-MM-dd in the server's time zone
     * @apiSuccess {String} id Acl ID
     * @apiSuccess {String="READ","WRITE"} perm Permission
     * @apiSuccess {String} name Share name
     * @apiSuccess {String="SHARE"} type ACL type (always SHARE)
     * @apiSuccess {String} [expiry_date] Last day on which the link works
     * @apiSuccess {Boolean} [expired] True once that day has passed
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) NotFound Share not found
     * @apiPermission user
     * @apiVersion 1.5.0
     *
     * @param documentId Document ID
     * @param name Share name
     * @param expiryDateStr Last day of the link (optional)
     * @return Response
     */
    @PUT
    public Response add(
            @FormParam("id") String documentId,
            @FormParam("name") String name,
            @FormParam("expiry_date") String expiryDateStr) {
        if (!authenticate() || principal.isGuest()) {
            throw new ForbiddenClientException();
        }

        // Validate input data
        ValidationUtil.validateRequired(documentId, "id");
        name = ValidationUtil.validateLength(name, "name", 1, 36, true);
        LocalDate expiryDate = parseExpiryDate(expiryDateStr);

        // Check write permission on the document
        AclDao aclDao = new AclDao();
        if (!aclDao.checkPermission(documentId, PermType.WRITE, getTargetIdList(null))) {
            throw new NotFoundException();
        }

        // #111: lock the document owner's row FOR UPDATE (the same lock a self-delete of the owner takes)
        // and confirm the document is still active under it, so this share cannot attach to a document being
        // concurrently trashed by the owner's deletion. A null result means the document was deleted (or its
        // owner could not be locked active) while we waited — abort, fail closed.
        if (CredentialLifecycleUtil.lockDocumentOwnerForGrant(documentId) == null) {
            throw new NotFoundException();
        }

        // Create the share
        ShareDao shareDao = new ShareDao();
        Share share = new Share();
        share.setName(name);
        share.setExpiryDate(expiryDate);
        shareDao.create(share);
        
        // Create the ACL
        Acl acl = new Acl();
        acl.setSourceId(documentId);
        acl.setPerm(PermType.READ);
        acl.setType(AclType.USER);
        acl.setTargetId(share.getId());
        aclDao.create(acl, principal.getId());

        // Raise a document updated event
        DocumentUpdatedAsyncEvent event = new DocumentUpdatedAsyncEvent();
        event.setUserId(principal.getId());
        event.setDocumentId(documentId);
        ThreadLocalContext.get().addAsyncEvent(event);

        // Returns the created ACL
        return Response.ok().entity(shareJson(acl, share).build()).build();
    }

    /**
     * Sets, changes or removes the last day of a share link. The owner manages a link whether it has
     * expired or not.
     *
     * @api {post} /share/:id Change the last day of a share link
     * @apiName PostShare
     * @apiGroup Share
     * @apiParam {String} id Share ID
     * @apiParam {String} expiry_date Last day as yyyy-MM-dd in the server's time zone; required, and empty for
     *           a link that never expires
     * @apiSuccess {String} id Share ID
     * @apiSuccess {String="READ","WRITE"} perm Permission
     * @apiSuccess {String} name Share name
     * @apiSuccess {String="SHARE"} type ACL type (always SHARE)
     * @apiSuccess {String} [expiry_date] Last day on which the link works
     * @apiSuccess {Boolean} [expired] True once that day has passed
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) ShareNotFound Share not found
     * @apiError (client) DocumentNotFound Document not found
     * @apiPermission user
     *
     * @param id Share ID
     * @param expiryDateStr Last day, or empty to remove it
     * @return Response
     */
    @POST
    @Path("{id: [a-z0-9\\-]+}")
    public Response update(
            @PathParam("id") String id,
            @FormParam("expiry_date") String expiryDateStr) {
        if (!authenticate() || principal.isGuest()) {
            throw new ForbiddenClientException();
        }
        // Only an explicitly empty value removes the last day: a form that lost the field must not bring an
        // expired link back for good.
        ValidationUtil.validateRequired(expiryDateStr, "expiry_date");
        LocalDate expiryDate = parseExpiryDate(expiryDateStr);

        // The same checks as a deletion: a link is managed by whoever may write its document, and a stranger
        // learns no more than that the document was not found.
        ShareExpiry.Change change = ShareExpiry.changeLastDay(id, expiryDate, getTargetIdList(null), principal.getId());
        switch (change.outcome()) {
            case SHARE_NOT_FOUND -> throw new ClientException("ShareNotFound",
                    MessageFormat.format("Share not found: {0}", id));
            case DOCUMENT_NOT_WRITABLE -> throw new ClientException("DocumentNotFound",
                    MessageFormat.format("Document not found: {0}", change.acl().getSourceId()));
            case CHANGED -> {
                // Answered below
            }
        }
        Acl acl = change.acl();
        Share share = change.share();
        return Response.ok().entity(shareJson(acl, share).build()).build();
    }

    private static final Pattern EXPIRY_DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");

    /**
     * Reads the last day of a link. Absent or empty means the link never expires. A day in the past is
     * accepted: it ends the link at once.
     */
    private static LocalDate parseExpiryDate(String value) {
        if (value == null || value.isEmpty()) {
            return null;
        }
        if (EXPIRY_DATE.matcher(value).matches()) {
            try {
                return LocalDate.parse(value, DateTimeFormatter.ISO_LOCAL_DATE);
            } catch (DateTimeParseException e) {
                // Falls through to the validation error
            }
        }
        throw new ClientException("ValidationError", "expiry_date must be a date as yyyy-MM-dd");
    }

    private static JsonObjectBuilder shareJson(Acl acl, Share share) {
        JsonObjectBuilder json = Json.createObjectBuilder()
                .add("perm", acl.getPerm().name())
                .add("id", share.getId())
                .add("name", JsonUtil.nullable(share.getName()))
                .add("type", AclTargetType.SHARE.toString());
        if (share.getExpiryDate() != null) {
            json.add("expiry_date", share.getExpiryDate().toString())
                    .add("expired", ShareExpiry.isExpired(share.getExpiryDate()));
        }
        return json;
    }

    /**
     * Deletes a share.
     *
     * @api {delete} /share/:id Unshare a document
     * @apiName DeleteShare
     * @apiGroup Share
     * @apiParam {String} id Acl ID
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ShareNotFound Share not found
     * @apiError (client) DocumentNotFound Document not found
     * @apiPermission user
     * @apiVersion 1.5.0
     *
     * @param id Share ID
     * @return Response
     */
    @DELETE
    @Path("{id: [a-z0-9\\-]+}")
    public Response delete(
            @PathParam("id") String id) {
        if (!authenticate() || principal.isGuest()) {
            throw new ForbiddenClientException();
        }

        // Check that the user can share the linked document
        AclDao aclDao = new AclDao();
        List<Acl> aclList = aclDao.getByTargetId(id);
        if (aclList.isEmpty()) {
            throw new ClientException("ShareNotFound", MessageFormat.format("Share not found: {0}", id));
        }

        Acl acl = aclList.get(0);
        if (!aclDao.checkPermission(acl.getSourceId(), PermType.WRITE, getTargetIdList(null))) {
            throw new ClientException("DocumentNotFound", MessageFormat.format("Document not found: {0}", acl.getSourceId()));
        }

        // Delete the share
        ShareDao shareDao = new ShareDao();
        shareDao.delete(id);

        // Raise a document updated event
        DocumentUpdatedAsyncEvent event = new DocumentUpdatedAsyncEvent();
        event.setUserId(principal.getId());
        event.setDocumentId(acl.getSourceId());
        ThreadLocalContext.get().addAsyncEvent(event);
        
        // Always return OK
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("status", "ok");
        return Response.ok().entity(response.build()).build();
    }
}
