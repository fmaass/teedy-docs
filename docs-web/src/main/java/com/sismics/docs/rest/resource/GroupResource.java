package com.sismics.docs.rest.resource;

import com.google.common.base.Strings;
import com.google.common.collect.Sets;
import com.sismics.docs.core.constant.Constants;
import com.sismics.docs.core.dao.GroupDao;
import com.sismics.docs.core.dao.RoleBaseFunctionDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.dao.criteria.GroupCriteria;
import com.sismics.docs.core.dao.criteria.UserCriteria;
import com.sismics.docs.core.dao.dto.GroupDto;
import com.sismics.docs.core.dao.dto.UserDto;
import com.sismics.docs.core.exception.InactiveGroupException;
import com.sismics.docs.core.model.jpa.Group;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.model.jpa.UserGroup;
import com.sismics.docs.core.util.EffectiveRightsUtil;
import com.sismics.docs.core.util.PrincipalDeletionUtil;
import com.sismics.docs.core.util.RouteModelStepUtil;
import com.sismics.docs.core.util.jpa.SortCriteria;
import com.sismics.docs.rest.constant.BaseFunction;
import com.sismics.rest.exception.ClientException;
import com.sismics.rest.exception.ForbiddenClientException;
import com.sismics.rest.util.ValidationUtil;
import com.sismics.util.JsonUtil;

import jakarta.json.Json;
import jakarta.json.JsonArrayBuilder;
import jakarta.json.JsonObjectBuilder;
import jakarta.ws.rs.*;
import jakarta.ws.rs.core.Response;
import java.text.MessageFormat;
import java.util.List;
import java.util.Objects;
import java.util.Set;

/**
 * Group REST resources.
 * 
 * @author bgamard
 */
@Path("/group")
public class GroupResource extends BaseResource {
    /**
     * Add a group.
     *
     * @api {put} /group Add a group
     * @apiName PutGroup
     * @apiGroup Group
     * @apiParam {String} name Group name
     * @apiParam {String} [parent] Parent group name
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) GroupAlreadyExists This group already exists
     * @apiError (client) ParentGroupNotFound Parent group not found
     * @apiPermission admin
     * @apiVersion 1.5.0
     *
     * @return Response
     */
    @PUT
    public Response add(@FormParam("parent") String parentName,
            @FormParam("name") String name) {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }
        checkBaseFunction(BaseFunction.ADMIN);
        
        // Validate input
        name = ValidationUtil.validateLength(name, "name", 1, 50, false);
        ValidationUtil.validateAlphanumeric(name, "name");
        
        // Avoid duplicates
        GroupDao groupDao = new GroupDao();
        Group existingGroup = groupDao.getActiveByName(name);
        if (existingGroup != null) {
            throw new ClientException("GroupAlreadyExists", MessageFormat.format("This group already exists: {0}", name));
        }
        
        // Validate parent
        String parentId = null;
        if (!Strings.isNullOrEmpty(parentName)) {
            Group parentGroup = groupDao.getActiveByName(parentName);
            if (parentGroup == null) {
                throw new ClientException("ParentGroupNotFound", MessageFormat.format("This group does not exists: {0}", parentName));
            }
            parentId = parentGroup.getId();
        }
        
        // Create the group
        groupDao.create(new Group()
                .setName(name)
                .setParentId(parentId), principal.getId());
        
        // Always return OK
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("status", "ok");
        return Response.ok().entity(response.build()).build();
    }
    
    /**
     * Update a group.
     *
     * @api {post} /group/:name Update a group
     * @apiName PostGroup
     * @apiGroup Group
     * @apiParam {String} name Group name
     * @apiParam {String} [parent] Parent group name
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) GroupAlreadyExists This group already exists
     * @apiError (client) ParentGroupNotFound Parent group not found
     * @apiError (client) NotFound Group not found
     * @apiError (client) LastAdministratorError The change would leave no enabled administrator
     * @apiError (client) GuestAdministratorError The change would give the guest account the administrator right
     * @apiPermission admin
     * @apiVersion 1.5.0
     *
     * @return Response
     */
    @POST
    @Path("{groupName: [a-zA-Z0-9_]+}")
    public Response update(@PathParam("groupName") String groupName,
            @FormParam("parent") String parentName,
            @FormParam("name") String name) {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }
        checkBaseFunction(BaseFunction.ADMIN);
        
        // Validate input
        name = ValidationUtil.validateLength(name, "name", 1, 50, false);
        ValidationUtil.validateAlphanumeric(name, "name");
        
        // Get the group (by its old name), locking the row FOR UPDATE. This is the first step of the
        // group-first route-model integrity protocol: any concurrent route-model create/update that
        // references this group locks the same row before it validates/writes, so its blob write and
        // this rename+repair cannot interleave.
        GroupDao groupDao = new GroupDao();
        Group group = groupDao.getActiveByNameForUpdate(groupName);
        if (group == null) {
            throw new NotFoundException();
        }
        String oldName = group.getName();

        // Avoid duplicates
        Group existingGroup = groupDao.getActiveByName(name);
        if (existingGroup != null && !existingGroup.getId().equals(group.getId())) {
            throw new ClientException("GroupAlreadyExists", MessageFormat.format("This group already exists: {0}", name));
        }

        // Validate parent
        String parentId = null;
        if (!Strings.isNullOrEmpty(parentName)) {
            Group parentGroup = groupDao.getActiveByName(parentName);
            if (parentGroup == null) {
                throw new ClientException("ParentGroupNotFound", MessageFormat.format("This group does not exists: {0}", parentName));
            }
            parentId = parentGroup.getId();
        }

        // Prior observable contract: EVERY group update (renaming or not) reports the route models
        // referencing this group in the route_models_affected warning payload.
        List<String> affectedRouteModels = PrincipalDeletionUtil.findAffectedRouteModelNames(group.getId());

        // Route models resolve their step targets by name. On a real rename, repair every affected
        // model's stored blob in-transaction so the rename does not orphan the reference: PREPARE
        // locks each referencing route-model row (deterministic order), re-reads its blob fresh,
        // rewrites the GROUP target to the new name, and preflights ALL repaired blob lengths against
        // the column limit BEFORE anything is mutated — an overflow aborts the whole rename with a
        // ValidationError naming the offending models (nothing written, group name unchanged).
        // Same-name updates produce an empty plan (no repair).
        RouteModelStepUtil.GroupRenameRepairPlan repairPlan;
        try {
            repairPlan = RouteModelStepUtil.prepareGroupRenameRepair(oldName, name);
        } catch (RouteModelStepUtil.RouteModelStepOverflowException e) {
            throw new ClientException("ValidationError", e.getMessage());
        }

        // Moving a group moves the rights of everybody in it, the guest's included.
        boolean moved = !Objects.equals(group.getParentId(), parentId);
        Set<String> guestAdministratorGroups = moved ? guestAdministratorGroups() : Set.of();

        // Update the group FIRST, then apply the repair: applying re-syncs the derived
        // T_ROUTE_MODEL_TARGET index from the repaired blob, whose new group name only resolves once
        // the rename is visible to this transaction.
        groupDao.update(group.setName(name)
                .setParentId(parentId), principal.getId());
        RouteModelStepUtil.applyGroupRenameRepair(repairPlan);
        if (moved) {
            requireEnabledAdministrator(null);
            refuseNewGuestAdministratorPath(guestAdministratorGroups);
        }

        // Return OK plus the warning payload naming any route models that referenced this group.
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("status", "ok");
        UserResource.addRouteModelsAffected(response, affectedRouteModels);
        return Response.ok().entity(response.build()).build();
    }

    /**
     * Delete a group.
     *
     * @api {delete} /group/:name Delete a group
     * @apiName DeleteGroup
     * @apiGroup Group
     * @apiParam {String} name Group name
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) NotFound Group not found
     * @apiError (client) LastAdministratorError The change would leave no enabled administrator
     * @apiPermission admin
     * @apiVersion 1.5.0
     *
     * @return Response
     */
    @DELETE
    @Path("{groupName: [a-zA-Z0-9_]+}")
    public Response delete(@PathParam("groupName") String groupName) {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }
        checkBaseFunction(BaseFunction.ADMIN);
        
        // Get the group, locking FOR UPDATE — in ascending id order — every GROUP row this deletion
        // writes: the target itself AND its active children, whose rows GroupDao.delete detaches
        // (#217). Locking only the target let two deletions of groups that are each other's parent take
        // those two rows in opposite directions and deadlock; the union is acquired up front so both
        // walk them the same way. See GroupDao.getActiveByNameWithChildrenForUpdate for why the child
        // set is discovered unlocked and not re-chased.
        //
        // #202: the target half of that acquisition is also the deletion half of the
        // group-vs-route-start serialization. RouteResource.start locks every GROUP-typed step target's
        // row (ascending id) BEFORE it creates the steps, so with this lock held a concurrent start
        // either commits its steps before the lock is granted here — and the cancel scan below, which
        // runs strictly after this acquisition in the SAME request transaction, therefore sees them — or
        // parks on this row and fails closed once this deletion commits. Reading the row unlocked let a
        // start slip between the scan and the delete: its steps landed after the scan had already run,
        // stranding an open step on a group that no longer exists.
        GroupDao groupDao = new GroupDao();
        Group group = groupDao.getActiveByNameWithChildrenForUpdate(groupName);
        if (group == null) {
            throw new NotFoundException();
        }

        // Ensure that the admin group is not deleted
        if (group.getRoleId() != null) {
            RoleBaseFunctionDao roleBaseFunctionDao = new RoleBaseFunctionDao();
            Set<String> baseFunctionSet = roleBaseFunctionDao.findByRoleId(Sets.newHashSet(group.getRoleId()));
            if (baseFunctionSet.contains(BaseFunction.ADMIN.name())) {
                throw new ClientException("ForbiddenError", "The administrators group cannot be deleted");
            }
        }

        // #202 implicit-acquisition audit of everything below, against the schema: no statement here
        // rewrites a foreign-key COLUMN, and PostgreSQL only re-checks a foreign key when its columns
        // change — endRoute writes status/end-date, endAllOpenSteps writes end-date/transition/comment,
        // the ACL and membership sweeps write only delete dates. T_ACL, T_AUDIT_LOG and T_USER_GROUP
        // declare no foreign keys at all. So this path acquires no row implicitly after the GROUP phase;
        // the only rows it takes are the groups locked above and, inside the cancel scan, the route
        // documents in ascending id (GROUP -> DOCUMENT). GroupDao.delete's "detach my children" update
        // (T_GROUP rows other than the target) was the one acquisition not covered by an explicit order
        // — the #217 deadlock when two concurrently deleted groups are each other's parent. Those rows
        // are now part of the ordered union taken above, so it writes only rows this transaction already
        // holds.
        //
        // Gracefully handle workflow references (never blocks): collect affected route models and
        // cancel active routes with an open step targeting this group.
        List<String> affectedRouteModels = PrincipalDeletionUtil.findAffectedRouteModelNames(group.getId());
        PrincipalDeletionUtil.cancelRoutesTargetingPrincipal(group.getId(), principal.getId());

        // Delete the group. Its members, and the members of the groups inside it, lose what it gave them.
        groupDao.delete(group.getId(), principal.getId());
        requireEnabledAdministrator(null);

        // Return OK plus a warning payload naming any route models that referenced this group.
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("status", "ok");
        UserResource.addRouteModelsAffected(response, affectedRouteModels);
        return Response.ok().entity(response.build()).build();
    }

    /**
     * Add a user to a group.
     *
     * @api {put} /group/:name Add a user to a group
     * @apiName PutGroupMember
     * @apiGroup Group
     * @apiParam {String} name Group name
     * @apiParam {String} username Username
     * @apiParam {String} [group_id] Id the caller expects the group to have
     * @apiParam {String} [user_id] Id the caller expects the user to have
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) NotFound Group or user not found
     * @apiError (client) StaleTargetError The group or the user now has another id than the one expected
     * @apiError (client) GuestAdministratorError The change would give the guest account the administrator right
     * @apiPermission admin
     * @apiVersion 1.5.0
     *
     * @param groupName Group name
     * @param username Username
     * @param groupId Expected group ID (optional)
     * @param userId Expected user ID (optional)
     * @return Response
     */
    @PUT
    @Path("{groupName: [a-zA-Z0-9_]+}")
    public Response addMember(@PathParam("groupName") String groupName,
            @FormParam("username") String username,
            @FormParam("group_id") String groupId,
            @FormParam("user_id") String userId) {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }
        checkBaseFunction(BaseFunction.ADMIN);
        
        // Validate input
        groupName = ValidationUtil.validateLength(groupName, "name", 1, 50, false);
        username = ValidationUtil.validateLength(username, "username", 1, 50, false);
        
        // Get the group
        GroupDao groupDao = new GroupDao();
        Group group = groupDao.getActiveByName(groupName);
        if (group == null) {
            throw new NotFoundException();
        }
        
        // Get the user
        UserDao userDao = new UserDao();
        User user = userDao.getActiveByUsername(username);
        if (user == null) {
            throw new NotFoundException();
        }
        refuseStaleTarget(groupId, group.getId());
        refuseStaleTarget(userId, user.getId());
        
        // Avoid duplicates -- FAST PATH ONLY. This unlocked read cannot serialize anything (#190): two
        // concurrent adds of the same pair both see "not a member" and both proceed. The authoritative
        // recheck is GroupDao.addMember's, under the group row lock; this merely skips the lock for the
        // common already-a-member case.
        List<GroupDto> groupDtoList = groupDao.findByCriteria(new GroupCriteria().setUserId(user.getId()), null);
        boolean found = false;
        for (GroupDto groupDto : groupDtoList) {
            if (groupDto.getId().equals(group.getId())) {
                found = true;
            }
        }

        if (!found) {
            boolean guest = Constants.GUEST_USER_ID.equals(user.getId());
            Set<String> guestAdministratorGroups = guest ? guestAdministratorGroups() : Set.of();

            // Add the membership
            UserGroup userGroup = new UserGroup();
            userGroup.setGroupId(group.getId());
            userGroup.setUserId(user.getId());
            try {
                groupDao.addMember(userGroup);
            } catch (InactiveGroupException e) {
                // The group was deleted between the read above and the membership lock. Same outcome as
                // the non-racy path: the already-declared "group not found" error, not a 500.
                throw new NotFoundException();
            }
            if (guest) {
                refuseNewGuestAdministratorPath(guestAdministratorGroups);
            }
        }

        // Always return OK
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("status", "ok");
        return Response.ok().entity(response.build()).build();
    }
    
    /**
     * Remove an user from a group.
     *
     * @api {delete} /group/:name/:username Remove a user from a group
     * @apiName DeleteGroupMember
     * @apiGroup Group
     * @apiParam {String} name Group name
     * @apiParam {String} username Username
     * @apiParam {String} [group_id] Id the caller expects the group to have
     * @apiParam {String} [user_id] Id the caller expects the user to have
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) NotFound Group or user not found
     * @apiError (client) StaleTargetError The group or the user now has another id than the one expected
     * @apiError (client) LastAdministratorError The change would leave no enabled administrator
     * @apiPermission admin
     * @apiVersion 1.5.0
     *
     * @param groupName Group name
     * @param username Username
     * @param groupId Expected group ID (optional)
     * @param userId Expected user ID (optional)
     * @return Response
     */
    @DELETE
    // Any name but a slash: directory sign-in stores names outside the local registration pattern, and the
    // form-based add takes them, so the removal must take them as well. Names such as "." are dropped from a
    // URL before it arrives; removeMemberById takes the account by its id instead.
    @Path("{groupName: [a-zA-Z0-9_]+}/{username: [^/]+}")
    public Response removeMember(@PathParam("groupName") String groupName,
            @PathParam("username") String username,
            @QueryParam("group_id") String groupId,
            @QueryParam("user_id") String userId) {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }
        checkBaseFunction(BaseFunction.ADMIN);
        
        // Validate input
        groupName = ValidationUtil.validateLength(groupName, "name", 1, 50, false);
        username = ValidationUtil.validateLength(username, "username", 1, 50, false);
        
        // Get the group
        GroupDao groupDao = new GroupDao();
        Group group = groupDao.getActiveByName(groupName);
        if (group == null) {
            throw new NotFoundException();
        }
        
        // Get the user
        UserDao userDao = new UserDao();
        User user = userDao.getActiveByUsername(username);
        if (user == null) {
            throw new NotFoundException();
        }
        refuseStaleTarget(groupId, group.getId());
        refuseStaleTarget(userId, user.getId());
        
        // Remove the membership
        groupDao.removeMember(group.getId(), user.getId());
        requireEnabledAdministrator(null);
        
        // Always return OK
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("status", "ok");
        return Response.ok().entity(response.build()).build();
    }
    
    /**
     * Remove a user, named by id, from a group.
     *
     * @api {delete} /group/:name/member/:id Remove a user named by id from a group
     * @apiName DeleteGroupMemberById
     * @apiGroup Group
     * @apiParam {String} name Group name
     * @apiParam {String} id User ID
     * @apiParam {String} [group_id] Id the caller expects the group to have
     * @apiSuccess {String} status Status OK
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) ValidationError Validation error
     * @apiError (client) NotFound Group or user not found
     * @apiError (client) StaleTargetError The group now has another id than the one expected
     * @apiError (client) LastAdministratorError The change would leave no enabled administrator
     * @apiPermission admin
     * @apiVersion 3.9.0
     *
     * @param groupName Group name
     * @param userId User ID
     * @param groupId Expected group ID (optional)
     * @return Response
     */
    @DELETE
    @Path("{groupName: [a-zA-Z0-9_]+}/member/{userId: [a-zA-Z0-9_-]+}")
    public Response removeMemberById(@PathParam("groupName") String groupName,
            @PathParam("userId") String userId,
            @QueryParam("group_id") String groupId) {
        if (!authenticate()) {
            throw new ForbiddenClientException();
        }
        checkBaseFunction(BaseFunction.ADMIN);

        String username = EffectiveRightsUtil.activeUsername(userId);
        if (username == null) {
            throw new NotFoundException();
        }
        return removeMember(groupName, username, groupId, userId);
    }

    /**
     * Returns all active groups.
     *
     * @api {get} /group Get groups
     * @apiName GetGroupList
     * @apiGroup Group
     * @apiParam {Number} sort_column Column index to sort on
     * @apiParam {Boolean} asc If true, sort in ascending order
     * @apiSuccess {Object[]} groups List of groups
     * @apiSuccess {String} groups.id ID. The seeded administrators group keeps the ID administrators when renamed
     * @apiSuccess {String} groups.name Name
     * @apiSuccess {String} groups.parent Parent name
     * @apiError (client) ForbiddenError Access denied
     * @apiPermission user
     * @apiVersion 1.5.0
     *
     * @param sortColumn Sort index
     * @param asc If true, ascending sorting, else descending
     * @return Response
     */
    @GET
    public Response list(
            @QueryParam("sort_column") Integer sortColumn,
            @QueryParam("asc") Boolean asc) {
        if (!authenticate() || principal.isGuest()) {
            throw new ForbiddenClientException();
        }
        
        JsonArrayBuilder groups = Json.createArrayBuilder();
        SortCriteria sortCriteria = new SortCriteria(sortColumn, asc);

        GroupDao groupDao = new GroupDao();
        List<GroupDto> groupDtoList = groupDao.findByCriteria(new GroupCriteria(), sortCriteria);
        for (GroupDto groupDto : groupDtoList) {
            groups.add(Json.createObjectBuilder()
                    .add("id", groupDto.getId())
                    .add("name", groupDto.getName())
                    .add("parent", JsonUtil.nullable(groupDto.getParentName())));
        }
        
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("groups", groups);
        return Response.ok().entity(response.build()).build();
    }
    
    /**
     * Get a group.
     *
     * @api {get} /group/:name Get a group
     * @apiName GetGroup
     * @apiGroup Group
     * @apiParam {String} name Group name
     * @apiSuccess {String} name Group name
     * @apiSuccess {String} parent Parent name
     * @apiSuccess {String[]} members List of members
     * @apiSuccess {String[]} member_ids IDs of the members, in the same order
     * @apiError (client) ForbiddenError Access denied
     * @apiError (client) NotFound Group not found
     * @apiPermission user
     * @apiVersion 1.5.0
     *
     * @param groupName Group name
     * @return Response
     */
    @GET
    @Path("{groupName: [a-zA-Z0-9_]+}")
    public Response get(@PathParam("groupName") String groupName) {
        if (!authenticate() || principal.isGuest()) {
            throw new ForbiddenClientException();
        }
        
        // Get the group
        GroupDao groupDao = new GroupDao();
        Group group = groupDao.getActiveByName(groupName);
        if (group == null) {
            throw new NotFoundException();
        }
        
        // Build the response
        JsonObjectBuilder response = Json.createObjectBuilder()
                .add("name", group.getName());
        
        // Get the parent
        if (group.getParentId() != null) {
            Group parentGroup = groupDao.getActiveById(group.getParentId());
            response.add("parent", parentGroup.getName());
        }
        
        // Members
        JsonArrayBuilder members = Json.createArrayBuilder();
        UserDao userDao = new UserDao();
        List<UserDto> userDtoList = userDao.findByCriteria(new UserCriteria().setGroupId(group.getId()), new SortCriteria(1, true));
        JsonArrayBuilder memberIds = Json.createArrayBuilder();
        for (UserDto userDto : userDtoList) {
            members.add(userDto.getUsername());
            memberIds.add(userDto.getId());
        }
        response.add("members", members);
        response.add("member_ids", memberIds);
        
        return Response.ok().entity(response.build()).build();
    }
}
