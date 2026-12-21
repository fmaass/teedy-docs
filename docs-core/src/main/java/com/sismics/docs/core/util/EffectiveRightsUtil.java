package com.sismics.docs.core.util;

import com.sismics.docs.core.constant.Constants;
import com.sismics.docs.core.dao.GroupDao;
import com.sismics.docs.core.dao.RoleBaseFunctionDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.dao.criteria.GroupCriteria;
import com.sismics.docs.core.dao.criteria.UserCriteria;
import com.sismics.docs.core.dao.dto.GroupDto;
import com.sismics.docs.core.dao.dto.UserDto;
import com.sismics.util.context.ThreadLocalContext;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The rights an account holds once signed in, worked out by the one rule sign-in uses, and the checks
 * built on it that keep at least one enabled administrator and keep the guest account from becoming one.
 */
public final class EffectiveRightsUtil {
    /** Name of the administrator base function. */
    public static final String ADMIN_BASE_FUNCTION = "ADMIN";

    /** Id of the seeded administrators group. Its name can change, its id cannot. */
    public static final String ADMINISTRATORS_GROUP_ID = "administrators";

    private EffectiveRightsUtil() {
    }

    /**
     * What an account holds once signed in.
     *
     * @param groups every group the account belongs to, directly or because its group sits inside it
     * @param baseFunctions the base functions of the account's own role and of all those groups' roles
     */
    public record EffectiveRights(List<GroupDto> groups, Set<String> baseFunctions) {
        public Set<String> groupIds() {
            Set<String> groupIds = new HashSet<>();
            for (GroupDto group : groups) {
                groupIds.add(group.getId());
            }
            return groupIds;
        }

        public boolean isAdministrator() {
            return baseFunctions.contains(ADMIN_BASE_FUNCTION);
        }
    }

    /**
     * What an account holds once signed in: {@link #resolveByRoleAndGroups}, except for the guest account. It
     * never holds the administrator right, and never counts as a member of the seeded administrators group,
     * whose id alone lets an account past every ACL. Older data may still give the guest either one.
     *
     * @param userId Account ID
     * @param roleId The account's own role ID
     * @return What the account holds
     */
    public static EffectiveRights resolve(String userId, String roleId) {
        EffectiveRights rights = resolveByRoleAndGroups(userId, roleId);
        if (!Constants.GUEST_USER_ID.equals(userId)) {
            return rights;
        }
        List<GroupDto> groups = new ArrayList<>();
        for (GroupDto group : rights.groups()) {
            if (!ADMINISTRATORS_GROUP_ID.equals(group.getId())) {
                groups.add(group);
            }
        }
        Set<String> baseFunctions = new HashSet<>(rights.baseFunctions());
        baseFunctions.remove(ADMIN_BASE_FUNCTION);
        return new EffectiveRights(groups, baseFunctions);
    }

    /**
     * The role and group rule on its own: the account's own role, plus the role of every group it belongs to
     * and of every group those sit inside. The checks that refuse new grants to the guest look at this, because
     * {@link #resolve} hides from them what they are checking.
     *
     * @param userId Account ID
     * @param roleId The account's own role ID
     * @return What the rule gives the account
     */
    public static EffectiveRights resolveByRoleAndGroups(String userId, String roleId) {
        List<GroupDto> groups = new GroupDao().findByCriteria(new GroupCriteria()
                .setUserId(userId)
                .setRecursive(true), null);
        Set<String> roleIds = new HashSet<>();
        for (GroupDto group : groups) {
            if (group.getRoleId() != null) {
                roleIds.add(group.getRoleId());
            }
        }
        roleIds.add(roleId);
        return new EffectiveRights(groups, new RoleBaseFunctionDao().findByRoleId(roleIds));
    }

    /**
     * Whether at least one account other than {@code excludedUserId} would be an administrator when it signs
     * in now: not deleted, not disabled, not the guest account nor another one named guest, and holding the
     * right by the sign-in rule.
     * Changes this request has made but not yet written are written first, so they are counted.
     *
     * @param excludedUserId Account about to go away, or null
     * @return true if such an administrator exists
     */
    public static boolean hasEnabledAdministrator(String excludedUserId) {
        ThreadLocalContext.get().getEntityManager().flush();
        for (UserDto user : new UserDao().findByCriteria(new UserCriteria(), null)) {
            // Another account named exactly guest does not count: password and directory sign-in under that name
            // always reach the seeded guest instead. Leaving it out can only refuse a change; counting it could
            // leave nobody able to sign in as an administrator.
            if (user.getDisableTimestamp() != null
                    || Constants.GUEST_USER_ID.equals(user.getId())
                    || Constants.GUEST_USER_ID.equals(user.getUsername())
                    || user.getId().equals(excludedUserId)) {
                continue;
            }
            if (resolve(user.getId(), user.getRoleId()).isAdministrator()) {
                return true;
            }
        }
        return false;
    }

    /**
     * The username of an account that is not deleted, found by its id, which never changes.
     *
     * @param userId Account ID
     * @return Username, or null when no such account exists
     */
    public static String activeUsername(String userId) {
        return new UserDao().findByCriteria(new UserCriteria().setUserId(userId), null)
                .stream().findFirst().map(UserDto::getUsername).orElse(null);
    }

    /**
     * Ids of the guest account's own groups through which the role and group rule would give it the
     * administrator right. A change that adds one is giving the guest a new path to the right. Changes this
     * request has made but not yet written are written first.
     *
     * @return Group ids
     */
    public static Set<String> guestAdministratorGroupIds() {
        ThreadLocalContext.get().getEntityManager().flush();
        UserDto guest = new UserDao().findByCriteria(new UserCriteria().setUserId(Constants.GUEST_USER_ID), null)
                .stream().findFirst().orElse(null);
        Set<String> ids = new HashSet<>();
        if (guest != null) {
            for (GroupDto group : administratorGroups(guest.getId(), resolveByRoleAndGroups(guest.getId(), guest.getRoleId()))) {
                ids.add(group.getId());
            }
        }
        return ids;
    }

    /**
     * Names of the account's own groups that make it an administrator: groups whose role holds the right,
     * or that sit, at any depth the sign-in rule follows, inside a group whose role does.
     *
     * @param userId Account ID
     * @param rights What the account holds, from {@link #resolve}
     * @return Group names, sorted
     */
    public static List<String> administratorGroupNames(String userId, EffectiveRights rights) {
        List<String> names = new ArrayList<>();
        for (GroupDto group : administratorGroups(userId, rights)) {
            names.add(group.getName());
        }
        names.sort(null);
        return names;
    }

    private static List<GroupDto> administratorGroups(String userId, EffectiveRights rights) {
        List<GroupDto> result = new ArrayList<>();
        if (!rights.isAdministrator()) {
            return result;
        }
        Map<String, GroupDto> groupsById = new HashMap<>();
        Set<String> roleIds = new HashSet<>();
        for (GroupDto group : rights.groups()) {
            groupsById.put(group.getId(), group);
            if (group.getRoleId() != null) {
                roleIds.add(group.getRoleId());
            }
        }
        Set<String> adminRoleIds = new RoleBaseFunctionDao().getRoleIdsWithBaseFunction(ADMIN_BASE_FUNCTION, roleIds);
        List<GroupDto> ownGroups = new GroupDao().findByCriteria(new GroupCriteria().setUserId(userId), null);
        for (GroupDto ownGroup : ownGroups) {
            // Walk up only through groups the sign-in rule itself reached, and from this membership no further
            // than that rule follows it, so this names exactly the groups that rule gave the right through.
            GroupDto group = groupsById.get(ownGroup.getId());
            for (int edges = 0; group != null; edges++) {
                if (group.getRoleId() != null && adminRoleIds.contains(group.getRoleId())) {
                    result.add(ownGroup);
                    break;
                }
                if (edges == GroupDao.MAX_PARENT_DEPTH || group.getParentId() == null) {
                    break;
                }
                group = groupsById.get(group.getParentId());
            }
        }
        return result;
    }
}
