package com.sismics.docs.rest.resource;

import com.google.common.collect.Lists;
import com.sismics.docs.core.util.EffectiveRightsUtil;
import com.sismics.docs.core.util.SecurityUtil;
import com.sismics.docs.rest.constant.BaseFunction;
import com.sismics.rest.exception.ClientException;
import com.sismics.rest.exception.ForbiddenClientException;
import com.sismics.security.IPrincipal;
import com.sismics.security.UserPrincipal;
import com.sismics.util.filter.SecurityFilter;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;

import java.security.Principal;
import java.util.List;
import java.util.Set;

/**
 * Base class of REST resources.
 * 
 * @author jtremeaux
 */
@Consumes(MediaType.APPLICATION_FORM_URLENCODED)
@Produces(MediaType.APPLICATION_JSON)
public abstract class BaseResource {
    /**
     * @apiDefine admin Admin
     * Only the admin user can access this resource
     */

    /**
     * @apiDefine user Authenticated user
     * All authenticated users can access this resource
     */

    /**
     * @apiDefine none Anonymous user
     * This resource can be accessed anonymously
     */

    /**
     * @apiDefine server Server error
     */

    /**
     * @apiDefine client Client error
     */

    /**
     * Injects the HTTP request.
     */
    @Context
    protected HttpServletRequest request;
    
    /**
     * Application key.
     */
    @QueryParam("app_key")
    protected String appKey;
    
    /**
     * Principal of the authenticated user.
     */
    protected IPrincipal principal;

    /**
     * This method is used to check if the user is authenticated.
     * 
     * @return True if the user is authenticated and not anonymous
     */
    protected boolean authenticate() {
        Principal principal = (Principal) request.getAttribute(SecurityFilter.PRINCIPAL_ATTRIBUTE);
        if (principal instanceof IPrincipal) {
            this.principal = (IPrincipal) principal;
            return !this.principal.isAnonymous();
        } else {
            return false;
        }
    }
    
    /**
     * @return True if a device token authenticated the request
     */
    protected boolean isDeviceTokenRequest() {
        return SecurityFilter.MECHANISM_DEVICE_TOKEN.equals(request.getAttribute(SecurityFilter.AUTH_MECHANISM_ATTRIBUTE));
    }

    /**
     * Checks if the request may use a base function. Throw an exception if the check fails.
     *
     * <p>A device token never has the administrator right: a lost device must not be enough to take over the
     * server, or to set up an access that outlives the revocation of the device.</p>
     *
     * @param baseFunction Base function to check
     */
    void checkBaseFunction(BaseFunction baseFunction) {
        if (baseFunction == BaseFunction.ADMIN && isDeviceTokenRequest()) {
            throw new ForbiddenClientException();
        }
        if (!hasBaseFunction(baseFunction)) {
            throw new ForbiddenClientException();
        }
    }
    
    /**
     * Checks if the user has a base function.
     * 
     * @param baseFunction Base function to check
     * @return True if the user has the base function
     */
    boolean hasBaseFunction(BaseFunction baseFunction) {
        if (!(principal instanceof UserPrincipal)) {
            return false;
        }
        Set<String> baseFunctionSet = ((UserPrincipal) principal).getBaseFunctionSet();
        return baseFunctionSet != null && baseFunctionSet.contains(baseFunction.name());
    }

    /**
     * Refuses the request when, with its changes so far, nobody could sign in as an administrator any more.
     * The refusal rolls the whole request back, because the request transaction commits only on success.
     *
     * @param excludedUserId Account the request is about to delete, or null
     */
    static void requireEnabledAdministrator(String excludedUserId) {
        if (!EffectiveRightsUtil.hasEnabledAdministrator(excludedUserId)) {
            throw new ClientException("LastAdministratorError",
                    "This change would leave no enabled administrator");
        }
    }

    /**
     * The guest account's own groups through which it would hold the administrator right, before a change.
     *
     * @return Group ids, for {@link #refuseNewGuestAdministratorPath}
     */
    static Set<String> guestAdministratorGroups() {
        return EffectiveRightsUtil.guestAdministratorGroupIds();
    }

    /**
     * Refuses the request when, with its changes so far, the guest account would hold the administrator right
     * through a group it did not before. Older data that already does so is not a reason to refuse an
     * unrelated change; sign-in never grants the guest the right anyway.
     *
     * @param before {@link #guestAdministratorGroups} before the change
     */
    static void refuseNewGuestAdministratorPath(Set<String> before) {
        if (!before.containsAll(EffectiveRightsUtil.guestAdministratorGroupIds())) {
            throw new ClientException("GuestAdministratorError",
                    "The guest account cannot be given the administrator right");
        }
    }

    /**
     * Refuses the request when the caller named the id it expects and the name it sent now resolves to another
     * one: the group was renamed or the account deleted and made again since the caller read it.
     *
     * @param expectedId Id the caller expects, or null or blank when it named none
     * @param actualId Id the name resolves to now
     */
    static void refuseStaleTarget(String expectedId, String actualId) {
        if (expectedId != null && !expectedId.isBlank() && !expectedId.equals(actualId)) {
            throw new ClientException("StaleTargetError", "The group or the user changed since it was read");
        }
    }

    /**
     * Returns a list of ACL target ID.
     * 
     * @param shareId Share ID (optional)
     * @return List of ACL target ID
     */
    protected List<String> getTargetIdList(String shareId) {
        List<String> targetIdList = Lists.newArrayList(principal.getGroupIdSet());
        if (principal.getId() != null) {
            targetIdList.add(principal.getId());
        }
        // The share ID arrives as an untrusted request parameter (?share=). Only trust it as an ACL target
        // if it resolves to a genuine, active share; a forged value (e.g. "admin"/"administrators", or
        // another principal's ID) resolves to null and is dropped. Adding it blindly let ?share=admin inject
        // a reserved ACL name that SecurityUtil.skipAclCheck honours, bypassing the ACL check entirely
        // (CVE-2026-50885 / CVE-2025-11853). Share IDs are server-generated random UUIDs, so no reserved
        // name or principal ID can ever collide with a real share.
        if (SecurityUtil.isActiveShare(shareId)) {
            targetIdList.add(shareId);
        }
        return targetIdList;
    }
}
