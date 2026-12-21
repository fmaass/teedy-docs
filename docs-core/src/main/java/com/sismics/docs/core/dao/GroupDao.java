package com.sismics.docs.core.dao;

import com.google.common.base.Joiner;
import com.sismics.docs.core.constant.AuditLogType;
import com.sismics.docs.core.dao.criteria.GroupCriteria;
import com.sismics.docs.core.dao.dto.GroupDto;
import com.sismics.docs.core.exception.InactiveGroupException;
import com.sismics.docs.core.model.jpa.Group;
import com.sismics.docs.core.model.jpa.UserGroup;
import com.sismics.docs.core.util.AuditLogUtil;
import com.sismics.docs.core.util.jpa.QueryParam;
import com.sismics.docs.core.util.jpa.QueryUtil;
import com.sismics.docs.core.util.jpa.SortCriteria;
import com.sismics.util.context.ThreadLocalContext;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.NoResultException;
import jakarta.persistence.Query;
import jakarta.persistence.TypedQuery;
import java.util.*;

/**
 * Group DAO.
 * 
 * @author bgamard
 */
public class GroupDao {
    /**
     * How many parent edges a recursive search follows from each of a person's own groups. Sign-in takes its
     * groups from that search, so whatever explains its result must stop at the same depth.
     */
    public static final int MAX_PARENT_DEPTH = 10;

    /**
     * Returns a group by name.
     * 
     * @param name Name
     * @return Group
     */
    public Group getActiveByName(String name) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select g from Group g where g.name = :name and g.deleteDate is null");
        q.setParameter("name", name);
        try {
            return (Group) q.getSingleResult();
        } catch (NoResultException e) {
            return null;
        }
    }
    
    /**
     * Returns a group by name, acquiring a pessimistic write lock (SELECT ... FOR UPDATE,
     * dialect-portable via LockModeType.PESSIMISTIC_WRITE — H2 and Postgres both emit FOR UPDATE) on
     * the group row for the remainder of the caller's transaction. This is the serialization point of
     * the group-first route-model integrity protocol: every writer of the {@code RTM_STEPS_C} step
     * blob (route-model create/update, group rename repair) locks each referenced GROUP row before it
     * validates group existence or writes the blob, so a route-model write naming a group and a rename
     * of that group cannot interleave. Returns null (without locking anything) if no active group has
     * the given name.
     *
     * @param name Group name
     * @return The locked active group, or null if none exists
     */
    public Group getActiveByNameForUpdate(String name) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<Group> q = em.createQuery("select g from Group g where g.name = :name and g.deleteDate is null", Group.class);
        q.setParameter("name", name);
        q.setLockMode(LockModeType.PESSIMISTIC_WRITE);
        try {
            return q.getSingleResult();
        } catch (NoResultException e) {
            return null;
        }
    }

    /**
     * Returns the ACTIVE groups whose name no longer equals their id, in ascending id order.
     *
     * <p>Legacy seeded groups are created with {@code GRP_ID_C = GRP_NAME_C} ({@code dbupdate-008}), so a
     * row where the two differ is a group that has been renamed at some point. That is the candidate set
     * of the startup route-model target drift repair (#312), which rewrites step blobs still naming such
     * a group by its id. Ascending id order is the process-wide group lock order.</p>
     *
     * @return Active groups whose id and name differ, ascending by id
     */
    public List<Group> findActiveWithNameDifferentFromId() {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<Group> q = em.createQuery(
                "select g from Group g where g.deleteDate is null and g.name <> g.id order by g.id asc", Group.class);
        return q.getResultList();
    }

    /**
     * Returns a group by ID, acquiring a pessimistic write lock (SELECT ... FOR UPDATE, dialect-portable
     * via {@link LockModeType#PESSIMISTIC_WRITE} — H2 and PostgreSQL both emit FOR UPDATE) on the group
     * row for the remainder of the caller's transaction.
     *
     * <p>The by-ID counterpart of {@link #getActiveByNameForUpdate(String)}, and the serialization point
     * of the membership protocol (#190): {@link #addMember(UserGroup)} receives only a group id and a
     * user id, so resolving a name in order to reuse the by-name lock would add a rename race of its own.
     * Returns null (without locking anything) if no active group has the given id — callers must fail
     * closed rather than proceed unserialized.</p>
     *
     * @param id Group ID
     * @return The locked active group, or null if it does not exist or is soft-deleted
     */
    public Group getActiveByIdForUpdate(String id) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<Group> q = em.createQuery("select g from Group g where g.id = :id and g.deleteDate is null", Group.class);
        q.setParameter("id", id);
        q.setLockMode(LockModeType.PESSIMISTIC_WRITE);
        try {
            return q.getSingleResult();
        } catch (NoResultException e) {
            return null;
        }
    }

    /**
     * Resolves an active group by name and acquires — FOR UPDATE, in ascending id order — every GROUP row
     * that {@link #delete(String, String)} of that group writes: the target row itself, and the rows of
     * its ACTIVE children, which the child-detach UPDATE sets {@code parentId = null} on.
     *
     * <p>#217: locking only the target (what the deletion used to do, via
     * {@link #getActiveByNameForUpdate(String)}) let two concurrent deletions of groups that are each
     * other's PARENT deadlock — each held its own row and then reached for the other's through the detach.
     * Ordering the detach itself, or pre-locking only the children, cannot fix that: with a single child
     * on each side there is nothing left to order. Only ONE acquisition of the whole union
     * {target} u {active children}, taken in ascending id order — the same discipline as every other
     * multi-group lock site (#202: {@code RouteResource.start}, {@code RouteModelStepUtil.lockGroupsByName})
     * — removes the cycle, because two deletions of a mutual pair discover the SAME two ids and therefore
     * walk them in the same direction.</p>
     *
     * <p><b>Scope of the guarantee.</b> Discovery is deliberately UNLOCKED, and the child set is not
     * chased once the locks are held. Among concurrent DELETIONS — the defect this closes — the discovered
     * set can only SHRINK by the time the locks are taken: a child deleted meanwhile gains a deleteDate,
     * {@link #getActiveByIdForUpdate(String)} then returns null for it so its row is simply not locked,
     * and the detach UPDATE's own {@code deleteDate is null} filter skips it. A lock held over a row that
     * turned out not to need one is harmless. The set can only GROW through a create/update that attaches
     * a parent edge, and those paths do not lock the parent they attach to (the group resource resolves it
     * with an unlocked read, and the parent column carries no foreign key) — a PRE-EXISTING defect of its
     * own, tracked separately and NOT closed here. Growth is deliberately not chased: taking a
     * newly-discovered LOWER id while already holding higher ones is a descending acquisition, which would
     * reintroduce exactly the cycle class this method exists to remove.</p>
     *
     * <p>Returns null when the name does not resolve to an active group, or no longer resolves to the same
     * one once the locks are held (a concurrent rename or deletion) — so callers keep their "group not
     * found" behaviour rather than deleting a row the caller did not name.</p>
     *
     * @param name Group name
     * @return The locked active group, or null if the name does not (still) resolve to one
     */
    public Group getActiveByNameWithChildrenForUpdate(String name) {
        // Discovery, unlocked: the target and the children whose rows the deletion will write.
        Group target = getActiveByName(name);
        if (target == null) {
            return null;
        }
        String targetId = target.getId();
        SortedSet<String> lockIdSet = new TreeSet<>(findActiveChildIds(targetId));
        lockIdSet.add(targetId);

        // Ordered acquisition: ascending id, one pass, before any group row is written.
        Group lockedTarget = null;
        for (String lockId : lockIdSet) {
            Group locked = getActiveByIdForUpdate(lockId);
            if (targetId.equals(lockId)) {
                lockedTarget = locked;
            }
        }
        if (lockedTarget == null) {
            // The target was deleted between discovery and its lock.
            return null;
        }

        // Re-validate under the locks: the name must still resolve to the row now held, or a concurrent
        // rename has moved it and this request no longer names what it locked.
        Group current = getActiveByName(name);
        if (current == null || !targetId.equals(current.getId())) {
            return null;
        }
        return lockedTarget;
    }

    /**
     * The IDs of a group's ACTIVE children — exactly the rows {@link #delete(String, String)}'s
     * child-detach UPDATE writes.
     *
     * @param groupId Parent group ID
     * @return Active child group IDs, empty when the group has none
     */
    private List<String> findActiveChildIds(String groupId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        TypedQuery<String> q = em.createQuery(
                "select g.id from Group g where g.parentId = :groupId and g.deleteDate is null", String.class);
        q.setParameter("groupId", groupId);
        return q.getResultList();
    }

    /**
     * Returns a group by ID.
     *
     * @param id Group ID
     * @return Group
     */
    public Group getActiveById(String id) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createQuery("select g from Group g where g.id = :id and g.deleteDate is null");
        q.setParameter("id", id);
        try {
            return (Group) q.getSingleResult();
        } catch (NoResultException e) {
            return null;
        }
    }
    
    /**
     * Creates a new group.
     * 
     * @param group Group
     * @param userId User ID
     * @return New ID
     */
    public String create(Group group, String userId) {
        // Create the UUID
        group.setId(UUID.randomUUID().toString());
        
        // Create the group
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        em.persist(group);
        
        // Create audit log
        AuditLogUtil.create(group, AuditLogType.CREATE, userId);
        
        return group.getId();
    }
    
    /**
     * Deletes a group.
     * 
     * @param groupId Group ID
     * @param userId User ID
     */
    public void delete(String groupId, String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
            
        // Get the group
        Query q = em.createQuery("select g from Group g where g.id = :id and g.deleteDate is null");
        q.setParameter("id", groupId);
        Group groupDb = (Group) q.getSingleResult();
        
        // Delete the group
        Date dateNow = new Date();
        groupDb.setDeleteDate(dateNow);
        
        // Delete linked data
        q = em.createQuery("update UserGroup ug set ug.deleteDate = :dateNow where ug.groupId = :groupId and ug.deleteDate is null");
        q.setParameter("dateNow", dateNow);
        q.setParameter("groupId", groupId);
        q.executeUpdate();
        
        q = em.createQuery("update Acl a set a.deleteDate = :dateNow where a.targetId = :groupId and a.deleteDate is null");
        q.setParameter("groupId", groupDb.getId());
        q.setParameter("dateNow", dateNow);
        q.executeUpdate();

        q = em.createQuery("update Group g set g.parentId = null where g.parentId = :groupId and g.deleteDate is null");
        q.setParameter("groupId", groupDb.getId());
        q.executeUpdate();

        // Create audit log
        AuditLogUtil.create(groupDb, AuditLogType.DELETE, userId);
    }
    
    /**
     * Add an user to a group, idempotently.
     *
     * <p>#190: the membership contract is "already a member = OK", so this must never be an
     * insert-and-translate. A blind insert racing another blind insert of the same pair produces two
     * ACTIVE rows (the defect); adding a unique index and catching the violation would be worse on
     * PostgreSQL, where a constraint violation poisons the whole transaction and turns the caller's
     * "already a member" success into a 500 at commit.</p>
     *
     * <p>Instead the pair is serialized on the GROUP row: lock the group FOR UPDATE, then re-read the
     * membership UNDER that lock. A concurrent add of the same pair either has not committed (this
     * blocks until it does) or has committed (the re-read finds it and returns its id), so exactly one
     * active row can ever exist and BOTH callers succeed. If the locked active group has disappeared the
     * call fails closed with {@link InactiveGroupException} rather than inserting unserialized.</p>
     *
     * <p>Lock order is GROUP -&gt; USER_GROUP. No path locks a USER row before a GROUP row (user deletion
     * does not touch T_USER_GROUP), so this introduces no cycle.</p>
     *
     * @param userGroup User group, with its group id and user id set
     * @return The membership ID — the newly created one, or the id of the EXISTING active membership
     * @throws InactiveGroupException if the group is not (or is no longer) active
     */
    public String addMember(UserGroup userGroup) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();

        // Serialize every add of this group's memberships on the group row.
        if (getActiveByIdForUpdate(userGroup.getGroupId()) == null) {
            throw new InactiveGroupException("Cannot add a member to an inactive group: " + userGroup.getGroupId());
        }

        // Re-check UNDER the lock: a competing add of the same pair has either committed (found here) or
        // cannot commit until this transaction releases the group row.
        List<UserGroup> existingList = findActiveMemberships(em, userGroup.getGroupId(), userGroup.getUserId());
        if (!existingList.isEmpty()) {
            return existingList.get(0).getId();
        }

        // Create the UUID
        userGroup.setId(UUID.randomUUID().toString());

        // Create the user group
        em.persist(userGroup);

        return userGroup.getId();
    }

    /**
     * Remove an user from a group.
     *
     * <p>Soft-deletes EVERY active row for the pair, not just one (#190): a database that predates the
     * 063 unique index may still hold duplicates, and removing one of them would leave the user a member
     * after an operation that reported success. Removing a non-member is a no-op, matching the endpoint's
     * documented always-OK contract (the previous single-result read raised on it).</p>
     *
     * @param groupId Group ID
     * @param userId User ID
     */
    public void removeMember(String groupId, String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();

        // Get every active user group for the pair
        List<UserGroup> userGroupDbList = findActiveMemberships(em, groupId, userId);

        // Delete the user groups
        Date dateNow = new Date();
        for (UserGroup userGroupDb : userGroupDbList) {
            userGroupDb.setDeleteDate(dateNow);
        }
    }

    /**
     * Returns every ACTIVE membership row for a (group, user) pair.
     *
     * @param em Entity manager
     * @param groupId Group ID
     * @param userId User ID
     * @return Active memberships, empty when the user is not a member
     */
    private List<UserGroup> findActiveMemberships(EntityManager em, String groupId, String userId) {
        TypedQuery<UserGroup> q = em.createQuery(
                "select ug from UserGroup ug where ug.groupId = :groupId and ug.userId = :userId and ug.deleteDate is null",
                UserGroup.class);
        q.setParameter("groupId", groupId);
        q.setParameter("userId", userId);
        return q.getResultList();
    }
    
    /**
     * Returns the list of all groups.
     * 
     * @param criteria Search criteria
     * @param sortCriteria Sort criteria
     * @return List of groups
     */
    public List<GroupDto> findByCriteria(GroupCriteria criteria, SortCriteria sortCriteria) {
        Map<String, Object> parameterMap = new HashMap<>();
        List<String> criteriaList = new ArrayList<>();
        
        StringBuilder sb = new StringBuilder("select g.GRP_ID_C as c0, g.GRP_NAME_C as c1, g.GRP_IDPARENT_C as c2, gp.GRP_NAME_C as c3, g.GRP_IDROLE_C ");
        if (criteria.getUserId() != null) {
            sb.append(" , ug.UGP_ID_C ");
        }
        sb.append(" from T_GROUP g ");
        sb.append(" left join T_GROUP gp on g.GRP_IDPARENT_C = gp.GRP_ID_C ");
        
        // Add search criterias
        if (criteria.getSearch() != null) {
            criteriaList.add("lower(g.GRP_NAME_C) like lower(:search)");
            parameterMap.put("search", "%" + criteria.getSearch() + "%");
        }
        if (criteria.getUserId() != null) {
            // Left join and post-filtering for recursive groups
            sb.append(criteria.isRecursive() ? " left " : "");
            sb.append(" join T_USER_GROUP ug on ug.UGP_IDGROUP_C = g.GRP_ID_C and ug.UGP_IDUSER_C = :userId and ug.UGP_DELETEDATE_D is null ");
            parameterMap.put("userId", criteria.getUserId());
        }
        
        criteriaList.add("g.GRP_DELETEDATE_D is null");

        sb.append(" where ");
        sb.append(Joiner.on(" and ").join(criteriaList));

        // Perform the search
        QueryParam queryParam = QueryUtil.getSortedQueryParam(new QueryParam(sb.toString(), parameterMap), sortCriteria);
        @SuppressWarnings("unchecked")
        List<Object[]> l = QueryUtil.getNativeQuery(queryParam).getResultList();
        
        // Assemble results
        List<GroupDto> groupDtoList = new ArrayList<>();
        List<GroupDto> userGroupDtoList = new ArrayList<>();
        for (Object[] o : l) {
            int i = 0;
            GroupDto groupDto = new GroupDto()
                .setId((String) o[i++])
                .setName((String) o[i++])
                .setParentId((String) o[i++])
                .setParentName((String) o[i++])
                .setRoleId((String) o[i++]);
            groupDtoList.add(groupDto);
            if (criteria.getUserId() != null && o[i] != null) {
                userGroupDtoList.add(groupDto);
            }
        }
        
        // Post-query filtering for recursive groups
        if (criteria.getUserId() != null && criteria.isRecursive()) {
            Set<GroupDto> filteredGroupDtoSet = new HashSet<>();
            for (GroupDto userGroupDto : userGroupDtoList) {
                filteredGroupDtoSet.add(userGroupDto); // Direct group
                findGroupParentHierarchy(filteredGroupDtoSet, groupDtoList, userGroupDto, 0); // Indirect groups
            }
            groupDtoList = new ArrayList<>(filteredGroupDtoSet);
        }
        
        return groupDtoList;
    }
    
    /**
     * Recursively search group's parents.
     * 
     * @param parentGroupDtoSet Resulting parents
     * @param groupDtoList All groups
     * @param userGroupDto Reference group to search from
     * @param depth Depth
     */
    private void findGroupParentHierarchy(Set<GroupDto> parentGroupDtoSet, List<GroupDto> groupDtoList, GroupDto userGroupDto, int depth) {
        if (userGroupDto.getParentId() == null || depth == MAX_PARENT_DEPTH) { // Bounded to avoid an infinite loop
            return;
        }
        
        for (GroupDto groupDto : groupDtoList) {
            if (groupDto.getId().equals(userGroupDto.getParentId())) {
                parentGroupDtoSet.add(groupDto); // Add parent
                findGroupParentHierarchy(parentGroupDtoSet, groupDtoList, groupDto, depth + 1); // Find parent's parents
            }
        }
    }
    
    /**
     * Update a group.
     * 
     * @param group Group to update
     * @param userId User ID
     * @return Updated group
     */
    public Group update(Group group, String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        
        // Get the group
        Query q = em.createQuery("select g from Group g where g.id = :id and g.deleteDate is null");
        q.setParameter("id", group.getId());
        Group groupDb = (Group) q.getSingleResult();
        
        // Update the group
        groupDb.setName(group.getName());
        groupDb.setParentId(group.getParentId());
        
        // Create audit log
        AuditLogUtil.create(groupDb, AuditLogType.UPDATE, userId);
        
        return groupDb;
    }
}

