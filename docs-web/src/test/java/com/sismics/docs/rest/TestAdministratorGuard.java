package com.sismics.docs.rest;

import com.sismics.docs.core.dao.DeviceTokenDao;
import com.sismics.docs.core.dao.GroupDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.dao.criteria.GroupCriteria;
import com.sismics.docs.core.dao.dto.GroupDto;
import com.sismics.docs.core.model.jpa.DeviceToken;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.model.jpa.UserGroup;
import com.sismics.docs.core.util.DeviceTokenUtil;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.filter.ApiKeyBasedSecurityFilter;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import com.sismics.util.jpa.EMF;
import jakarta.json.JsonArray;
import jakarta.json.JsonObject;
import jakarta.json.JsonString;
import jakarta.persistence.EntityManager;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Function;

/**
 * A change that would leave no enabled administrator is refused, and the guest account never becomes one.
 *
 * <p>Every fixture takes the seeded {@code admin} account out of play by disabling it, so the only enabled
 * administrator holds the right through a group: the seeded administrators group directly, or a group
 * that sits inside it. The guest account is always beside it. After each change the person's next request
 * to an administrator-only route shows which right they really hold.</p>
 */
public class TestAdministratorGuard extends BaseJerseyTest {
    /** An administrator-only read: 200 for an administrator, 403 for anybody else. */
    private static final String ADMIN_ONLY = "/app/config_smtp";

    private static final String ADMINISTRATORS_GROUP_ID = "administrators";

    private static final AtomicInteger SEQUENCE = new AtomicInteger();

    private final List<String> createdUsernames = new ArrayList<>();

    private String suffix;

    @AfterEach
    public void restoreSeededAdministrator() {
        // The test classes share one database per class: give the next test the seeded administrator back
        // and take every account this test made, and the guest's membership, out of play again.
        writeDb(em -> {
            UserDao userDao = new UserDao();
            User admin = userDao.getById("admin");
            admin.setDisableDate(null);
            em.merge(admin);
            for (String username : createdUsernames) {
                User user = userDao.getActiveByUsername(username);
                if (user != null) {
                    user.setDisableDate(new Date());
                    em.merge(user);
                }
            }
            // Older-data fixtures put the guest into groups and give it the administrator role: undo both.
            GroupDao groupDao = new GroupDao();
            for (GroupDto group : groupDao.findByCriteria(new GroupCriteria().setUserId("guest"), null)) {
                groupDao.removeMember(group.getId(), "guest");
            }
            // A stand-in named guest leaves first: the active-username index allows only one of them.
            for (User standIn : em.createQuery("select u from User u where lower(u.username) = 'guest'"
                    + " and u.id <> 'guest' and u.deleteDate is null", User.class).getResultList()) {
                standIn.setDeleteDate(new Date());
            }
            em.flush();
            User guest = userDao.getById("guest");
            guest.setRoleId("user");
            guest.setDeleteDate(null);
            guest.setDisableDate(null);
            em.merge(guest);
            return null;
        });
        createdUsernames.clear();
    }

    @Test
    public void aGuestDirectlyInTheAdministratorsGroupFromOlderDataIsNoAdministrator() {
        String bossToken = onlyAdministratorThrough(false);
        olderData(guest -> addGuestTo(ADMINISTRATORS_GROUP_ID));
        assertGuestHoldsNoAdministratorRight(bossToken);
    }

    @Test
    public void aGuestInAGroupInsideTheAdministratorsGroupFromOlderDataIsNoAdministrator() {
        String bossToken = onlyAdministratorThrough(true);
        olderData(guest -> addGuestTo(new GroupDao().getActiveByName(ops()).getId()));
        assertGuestHoldsNoAdministratorRight(bossToken);
    }

    @Test
    public void aGuestWithTheAdministratorRoleFromOlderDataIsNoAdministrator() {
        String bossToken = onlyAdministratorThrough(false);
        olderData(guest -> guest.setRoleId("admin"));
        assertGuestHoldsNoAdministratorRight(bossToken);
    }

    @Test
    public void aGuestThatOlderDataMadeAnAdministratorMayStillJoinAHarmlessGroup() {
        String visitors = "visitors" + nextSuffix();
        clientUtil.createGroup(visitors);
        String bossToken = onlyAdministratorThrough(false);
        olderData(guest -> addGuestTo(ADMINISTRATORS_GROUP_ID));

        Assertions.assertEquals(200, asUser(bossToken, "/group/" + visitors)
                .put(Entity.form(new Form().param("username", "guest"))).getStatus(),
                "a membership that gives no administrator right is not refused");
        Assertions.assertTrue(members(bossToken, visitors).contains("guest"));
    }

    @Test
    public void aMoveIsCheckedEvenWhenOlderDataAlreadyMadeTheGuestAnAdministrator() {
        String visitors = "visitors" + nextSuffix();
        clientUtil.createGroup(visitors);
        String bossToken = onlyAdministratorThrough(false);
        olderData(guest -> addGuestTo(ADMINISTRATORS_GROUP_ID));
        writeDb(em -> {
            addGuestTo(new GroupDao().getActiveByName(visitors).getId());
            return null;
        });

        Response response = asUser(bossToken, "/group/" + visitors)
                .post(Entity.form(new Form().param("name", visitors).param("parent", administratorsGroupName())));
        assertRefused(response, "GuestAdministratorError");
        Assertions.assertFalse(asUser(bossToken, "/group/" + visitors).get(JsonObject.class).containsKey("parent"));
    }

    @Test
    public void aDeviceTokenGetsNoAdministratorOnlyFields() {
        String adminToken = adminToken();
        String device = issueDeviceToken("admin");

        JsonObject byCookie = userListEntry(adminToken, "admin");
        Assertions.assertTrue(byCookie.containsKey("admin_effective"), "positive control: a signed-in administrator gets them");
        Assertions.assertTrue(byCookie.containsKey("requires_reassign"));
        Assertions.assertTrue(asUser(adminToken, "/user/admin").get(JsonObject.class).containsKey("requires_reassign"));

        JsonArray users = target().path("/user/list").request().header("Authorization", "Bearer " + device)
                .get(JsonObject.class).getJsonArray("users");
        Assertions.assertFalse(users.isEmpty());
        for (JsonObject user : users.getValuesAs(JsonObject.class)) {
            Assertions.assertFalse(user.containsKey("admin_effective"), user.getString("username"));
            Assertions.assertFalse(user.containsKey("admin_groups"), user.getString("username"));
            Assertions.assertFalse(user.containsKey("requires_reassign"), user.getString("username"));
        }
        JsonObject view = target().path("/user/admin").request().header("Authorization", "Bearer " + device)
                .get(JsonObject.class);
        Assertions.assertEquals("admin", view.getString("username"), "the device token is signed in");
        Assertions.assertFalse(view.containsKey("requires_reassign"));
    }

    @Test
    public void aProvisionedUsernameOutsideTheLocalPatternCanBeTakenOutOfAGroup() {
        String adminToken = adminToken();
        String username = "alice+office" + nextSuffix();
        String group = "staff" + suffix;
        clientUtil.createGroup(group);
        provisionUser(username);

        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group)
                .put(Entity.form(new Form().param("username", username))).getStatus());
        Assertions.assertTrue(members(adminToken, group).contains(username));

        Response response = asUser(adminToken, "/group/" + group + "/" + username).delete();
        Assertions.assertEquals(200, response.getStatus());
        Assertions.assertFalse(members(adminToken, group).contains(username));
    }

    @Test
    public void aUserNamedADotIsTakenOutOfAGroupByItsId() {
        String adminToken = adminToken();
        String group = "staff" + nextSuffix();
        clientUtil.createGroup(group);
        // A path segment "." is dropped before the server sees it, so the removal names the account by its id.
        provisionUser(".");
        String userId = userId(".");
        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group)
                .put(Entity.form(new Form().param("username", "."))).getStatus());
        JsonObject detail = asUser(adminToken, "/group/" + group).get(JsonObject.class);
        Assertions.assertEquals(List.of("."), strings(detail.getJsonArray("members")));
        Assertions.assertEquals(List.of(userId), strings(detail.getJsonArray("member_ids")));

        Response response = asUser(adminToken, "/group/" + group + "/member/" + userId, "group_id", groupId(group))
                .delete();
        Assertions.assertEquals(200, response.getStatus());
        Assertions.assertEquals(List.of(), members(adminToken, group));
    }

    @Test
    public void aMembershipChangeAimedAtAGroupRenamedSinceThePageLoadedIsRefused() {
        String adminToken = adminToken();
        String group = "staff" + nextSuffix();
        String member = "fred" + suffix;
        clientUtil.createGroup(group);
        createUser(member);
        String groupId = groupId(group);
        String userId = userId(member);
        // Meanwhile the group is renamed and another one takes its old name.
        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group)
                .post(Entity.form(new Form().param("name", group + "old"))).getStatus());
        clientUtil.createGroup(group);

        assertRefused(asUser(adminToken, "/group/" + group).put(Entity.form(new Form()
                .param("username", member).param("group_id", groupId).param("user_id", userId))), "StaleTargetError");
        Assertions.assertFalse(members(adminToken, group).contains(member));

        // The person is in both groups now; a removal meant for the renamed one must not touch the other.
        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group)
                .put(Entity.form(new Form().param("username", member))).getStatus());
        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group + "old")
                .put(Entity.form(new Form().param("username", member))).getStatus());
        assertRefused(asUser(adminToken, "/group/" + group + "/member/" + userId, "group_id", groupId).delete(),
                "StaleTargetError");
        assertRefused(asUser(adminToken, "/group/" + group + "/" + member, "group_id", groupId).delete(),
                "StaleTargetError");
        Assertions.assertTrue(members(adminToken, group).contains(member));

        // Positive control: under its current name the renamed group lets the person go.
        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group + "old/member/" + userId, "group_id", groupId)
                .delete().getStatus());
        Assertions.assertFalse(members(adminToken, group + "old").contains(member));
    }

    @Test
    public void anEmptyExpectedIdNamesNothingToCompare() {
        String adminToken = adminToken();
        String group = "staff" + nextSuffix();
        String member = "hank" + suffix;
        clientUtil.createGroup(group);
        createUser(member);

        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group).put(Entity.form(new Form()
                .param("username", member).param("group_id", "").param("user_id", ""))).getStatus());
        Assertions.assertTrue(members(adminToken, group).contains(member));
    }

    @Test
    public void aMembershipChangeAimedAtAUserDeletedAndMadeAgainIsRefused() {
        String adminToken = adminToken();
        String group = "staff" + nextSuffix();
        String member = "gina" + suffix;
        clientUtil.createGroup(group);
        createUser(member);
        String groupId = groupId(group);
        String oldId = userId(member);
        // Meanwhile the account is deleted and another one is made under the same name.
        Assertions.assertEquals(200, asUser(adminToken, "/user/" + member).delete().getStatus());
        createUser(member);
        Assertions.assertNotEquals(oldId, userId(member), "fixture: a new account");

        assertRefused(asUser(adminToken, "/group/" + group).put(Entity.form(new Form()
                .param("username", member).param("group_id", groupId).param("user_id", oldId))), "StaleTargetError");
        Assertions.assertFalse(members(adminToken, group).contains(member));

        // The new account joins; a removal meant for the old one must leave it in.
        Assertions.assertEquals(200, asUser(adminToken, "/group/" + group)
                .put(Entity.form(new Form().param("username", member))).getStatus());
        assertRefused(asUser(adminToken, "/group/" + group + "/" + member, "user_id", oldId).delete(),
                "StaleTargetError");
        Assertions.assertEquals(404, asUser(adminToken, "/group/" + group + "/member/" + oldId, "group_id", groupId)
                .delete().getStatus());
        Assertions.assertTrue(members(adminToken, group).contains(member));
    }

    @Test
    public void theGuestCannotBeDisabledOrDeletedUnderAnotherSpelling() {
        String adminToken = adminToken();
        // Whether "GUEST" finds the guest is the database's own name comparison: H2 here ignores case,
        // PostgreSQL does not. The answer to the update differs with it, so only its outcome is asserted.
        asUser(adminToken, "/user/GUEST").post(Entity.form(new Form().param("disabled", "true"))).close();
        Assertions.assertNull(readDb(em -> new UserDao().getById("guest").getDisableDate()), "the guest stays enabled");

        assertRefused(asUser(adminToken, "/user/GUEST").delete(), "ForbiddenError");
        Assertions.assertNull(readDb(em -> new UserDao().getById("guest").getDeleteDate()), "the guest stays");
    }

    @Test
    public void deletingAnySpellingOfTheGuestNameIsRefusedBeforeAnyAccountIsLookedUp() {
        String adminToken = adminToken();
        // No account answers to the name here, on any database: the path PostgreSQL takes for "GUEST".
        writeDb(em -> {
            User guest = new UserDao().getById("guest");
            guest.setDeleteDate(new Date());
            em.merge(guest);
            return null;
        });

        assertRefused(asUser(adminToken, "/user/GUEST").delete(), "ForbiddenError");
    }

    @Test
    public void anAccountWhoseNameOnlyContainsGuestCanStillBeDeleted() {
        String adminToken = adminToken();
        String name = "guesthouse" + nextSuffix();
        createUser(name);

        Assertions.assertEquals(200, asUser(adminToken, "/user/" + name).delete().getStatus());
    }

    @Test
    public void anAccountThatTookTheGuestNameDoesNotCountAsTheLastAdministrator() {
        String bossToken = onlyAdministratorThrough(false);
        // Older data: the seeded guest is gone, and an account named guest sits in the administrators group.
        // Guest sign-in refuses it, so it cannot keep the installation administered.
        writeDb(em -> {
            User guest = new UserDao().getById("guest");
            guest.setDeleteDate(new Date());
            em.merge(guest);
            em.flush();
            UserGroup membership = new UserGroup();
            membership.setGroupId(ADMINISTRATORS_GROUP_ID);
            membership.setUserId(createProvisioned("guest"));
            new GroupDao().addMember(membership);
            return null;
        });

        Response response = asUser(bossToken, "/group/" + administratorsGroupName() + "/" + boss()).delete();
        assertRefused(response, "LastAdministratorError");
        Assertions.assertEquals(200, adminOnlyStatus(bossToken), "the person is still an administrator");
    }

    @Test
    public void guestSignInReachesOnlyTheSeededGuestAccount() {
        String adminToken = adminToken();
        String guestToken = guestToken(adminToken);
        Assertions.assertEquals("guest", asUser(guestToken, "/user").get(JsonObject.class).getString("username"),
                "positive control: guest sign-in works");

        // Older data: the seeded guest is gone and an ordinary account carries its name.
        writeDb(em -> {
            User guest = new UserDao().getById("guest");
            guest.setDeleteDate(new Date());
            em.merge(guest);
            em.flush();
            return createProvisioned("guest");
        });
        Response response = target().path("/user/login").request()
                .post(Entity.form(new Form().param("username", "guest")));
        Assertions.assertEquals(403, response.getStatus(), "guest sign-in does not reach the stand-in");
    }

    @Test
    public void aGroupElevenEdgesBelowTheAdministratorsGroupIsNotNamedAsASource() {
        String adminToken = adminToken();
        List<String> chain = chainBelowTheAdministratorsGroup(11);
        String alice = "alice" + suffix;
        createUser(alice, administratorsGroupName(), chain.get(10));

        // Sign-in follows ten parent edges from each of the person's groups: the eleventh is out of reach.
        Assertions.assertEquals(List.of(administratorsGroupName()),
                strings(userListEntry(adminToken, alice).getJsonArray("admin_groups")));
    }

    @Test
    public void aGroupTenEdgesBelowTheAdministratorsGroupIsNamedAsASource() {
        String adminToken = adminToken();
        List<String> chain = chainBelowTheAdministratorsGroup(10);
        String alice = "alice" + suffix;
        createUser(alice, administratorsGroupName(), chain.get(9));

        List<String> expected = new ArrayList<>(List.of(administratorsGroupName(), chain.get(9)));
        expected.sort(null);
        Assertions.assertEquals(expected, strings(userListEntry(adminToken, alice).getJsonArray("admin_groups")));
    }

    @Test
    public void bringingTheGuestsGroupWithinTenEdgesIsANewPathToTheRight() {
        String adminToken = adminToken();
        List<String> chain = chainBelowTheAdministratorsGroup(11);
        // Older data: the guest sits in the administrators group and in the group eleven edges below it.
        writeDb(em -> {
            GroupDao groupDao = new GroupDao();
            addGuestTo(ADMINISTRATORS_GROUP_ID);
            addGuestTo(groupDao.getActiveByName(chain.get(10)).getId());
            return null;
        });

        // Moved one level up, that group is ten edges below: a path to the right the guest did not have.
        Response response = asUser(adminToken, "/group/" + chain.get(10)).post(Entity.form(new Form()
                .param("name", chain.get(10)).param("parent", chain.get(8))));
        assertRefused(response, "GuestAdministratorError");
    }

    @Test
    public void removingTheOnlyAdministratorFromTheAdministratorsGroupIsRefused() {
        String bossToken = onlyAdministratorThrough(false);

        Response response = asUser(bossToken, "/group/" + administratorsGroupName() + "/" + boss()).delete();
        assertRefused(response, "LastAdministratorError");

        Assertions.assertEquals(200, adminOnlyStatus(bossToken), "the person is still an administrator");
        Assertions.assertTrue(members(bossToken, administratorsGroupName()).contains(boss()));
    }

    @Test
    public void removingTheOnlyAdministratorFromAGroupInsideTheAdministratorsGroupIsRefused() {
        String bossToken = onlyAdministratorThrough(true);

        Response response = asUser(bossToken, "/group/" + ops() + "/" + boss()).delete();
        assertRefused(response, "LastAdministratorError");

        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
        Assertions.assertTrue(members(bossToken, ops()).contains(boss()));
    }

    @Test
    public void disablingTheOnlyAdministratorIsRefused() {
        String bossToken = onlyAdministratorThrough(true);

        Response response = asUser(bossToken, "/user/" + boss())
                .post(Entity.form(new Form().param("disabled", "true")));
        assertRefused(response, "LastAdministratorError");

        // A disabled account's session is dead, so a 200 here also proves the account is still enabled.
        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
    }

    @Test
    public void deletingTheOnlyAdministratorIsRefused() {
        String bossToken = onlyAdministratorThrough(false);

        Response response = asUser(bossToken, "/user/" + boss()).delete();
        assertRefused(response, "LastAdministratorError");

        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
    }

    @Test
    public void deletingTheGroupThatCarriesTheOnlyAdministratorIsRefused() {
        String bossToken = onlyAdministratorThrough(true);

        Response response = asUser(bossToken, "/group/" + ops()).delete();
        assertRefused(response, "LastAdministratorError");

        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
        Assertions.assertEquals(200, asUser(bossToken, "/group/" + ops()).get().getStatus(), "the group still exists");
    }

    @Test
    public void movingTheGroupThatCarriesTheOnlyAdministratorOutIsRefused() {
        String bossToken = onlyAdministratorThrough(true);

        // No parent: the group leaves the administrators group.
        Response response = asUser(bossToken, "/group/" + ops())
                .post(Entity.form(new Form().param("name", ops())));
        assertRefused(response, "LastAdministratorError");

        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
        JsonObject group = asUser(bossToken, "/group/" + ops()).get(JsonObject.class);
        Assertions.assertEquals(administratorsGroupName(), group.getString("parent"));
    }

    @Test
    public void theAdministratorsGroupStillCannotBeDeleted() {
        String bossToken = onlyAdministratorThrough(true);
        createUser("carol" + suffix, administratorsGroupName());

        // The older, stronger rule answers first even when another administrator would remain.
        Response response = asUser(bossToken, "/group/" + administratorsGroupName()).delete();
        assertRefused(response, "ForbiddenError");
        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
    }

    @Test
    public void aDisabledAdministratorAndTheGuestDoNotCount() {
        String bossToken = onlyAdministratorThrough(false);
        createUser("carol" + suffix, administratorsGroupName());
        writeDb(em -> {
            UserDao userDao = new UserDao();
            User carol = userDao.getActiveByUsername("carol" + suffix);
            carol.setDisableDate(new Date());
            em.merge(carol);
            // Older data may already hold the guest in the administrators group: it still does not count.
            UserGroup guestMembership = new UserGroup();
            guestMembership.setGroupId(ADMINISTRATORS_GROUP_ID);
            guestMembership.setUserId("guest");
            new GroupDao().addMember(guestMembership);
            return null;
        });

        Response response = asUser(bossToken, "/group/" + administratorsGroupName() + "/" + boss()).delete();
        assertRefused(response, "LastAdministratorError");
        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
    }

    @Test
    public void theGuestCannotJoinTheAdministratorsGroup() {
        String bossToken = onlyAdministratorThrough(false);

        Response response = asUser(bossToken, "/group/" + administratorsGroupName())
                .put(Entity.form(new Form().param("username", "guest")));
        assertRefused(response, "GuestAdministratorError");

        Assertions.assertFalse(members(bossToken, administratorsGroupName()).contains("guest"));
        Assertions.assertEquals(403, adminOnlyStatus(guestToken(bossToken)), "the guest is no administrator");
    }

    @Test
    public void theGuestCannotJoinAGroupInsideTheAdministratorsGroup() {
        String bossToken = onlyAdministratorThrough(true);

        Response response = asUser(bossToken, "/group/" + ops())
                .put(Entity.form(new Form().param("username", "guest")));
        assertRefused(response, "GuestAdministratorError");

        Assertions.assertFalse(members(bossToken, ops()).contains("guest"));
        Assertions.assertEquals(403, adminOnlyStatus(guestToken(bossToken)));
    }

    @Test
    public void aGroupHoldingTheGuestCannotBeMovedIntoTheAdministratorsGroup() {
        String visitors = "visitors" + nextSuffix();
        clientUtil.createGroup(visitors);
        String bossToken = onlyAdministratorThrough(false);
        Assertions.assertEquals(200, asUser(bossToken, "/group/" + visitors)
                .put(Entity.form(new Form().param("username", "guest"))).getStatus(),
                "the guest may join a group that gives no administrator right");

        Response response = asUser(bossToken, "/group/" + visitors)
                .post(Entity.form(new Form().param("name", visitors).param("parent", administratorsGroupName())));
        assertRefused(response, "GuestAdministratorError");

        JsonObject group = asUser(bossToken, "/group/" + visitors).get(JsonObject.class);
        Assertions.assertFalse(group.containsKey("parent"), "the group was not moved");
        Assertions.assertEquals(403, adminOnlyStatus(guestToken(bossToken)));
        writeDb(em -> {
            new GroupDao().removeMember(new GroupDao().getActiveByName(visitors).getId(), "guest");
            return null;
        });
    }

    @Test
    public void removingAnAdministratorIsAllowedWhileAnotherEnabledOneRemains() {
        String bossToken = onlyAdministratorThrough(true);
        createUser("carol" + suffix, administratorsGroupName());
        String carolToken = clientUtil.login("carol" + suffix);

        Response response = asUser(bossToken, "/group/" + ops() + "/" + boss()).delete();
        Assertions.assertEquals(200, response.getStatus());

        Assertions.assertEquals(403, adminOnlyStatus(bossToken), "the right is gone on the very next request");
        Assertions.assertEquals(200, adminOnlyStatus(carolToken));
    }

    @Test
    public void movingAGroupOutIsAllowedWhileAnotherEnabledAdministratorRemains() {
        String bossToken = onlyAdministratorThrough(true);
        createUser("carol" + suffix, administratorsGroupName());
        String carolToken = clientUtil.login("carol" + suffix);

        Response response = asUser(carolToken, "/group/" + ops())
                .post(Entity.form(new Form().param("name", ops())));
        Assertions.assertEquals(200, response.getStatus());

        Assertions.assertEquals(403, adminOnlyStatus(bossToken));
        Assertions.assertEquals(200, adminOnlyStatus(carolToken));
    }

    @Test
    public void deletingAGroupIsAllowedWhileAnotherEnabledAdministratorRemains() {
        String bossToken = onlyAdministratorThrough(true);
        createUser("carol" + suffix, administratorsGroupName());
        String carolToken = clientUtil.login("carol" + suffix);

        Assertions.assertEquals(200, asUser(carolToken, "/group/" + ops()).delete().getStatus());

        Assertions.assertEquals(403, adminOnlyStatus(bossToken));
        Assertions.assertEquals(200, adminOnlyStatus(carolToken));
    }

    @Test
    public void disablingAndDeletingAreAllowedWhileAnotherEnabledAdministratorRemains() {
        String bossToken = onlyAdministratorThrough(false);
        createUser("carol" + suffix, administratorsGroupName());
        createUser("dave" + suffix, administratorsGroupName());
        String carolToken = clientUtil.login("carol" + suffix);
        String daveToken = clientUtil.login("dave" + suffix);

        Assertions.assertEquals(200, asUser(bossToken, "/user/carol" + suffix)
                .post(Entity.form(new Form().param("disabled", "true"))).getStatus());
        Assertions.assertEquals(403, adminOnlyStatus(carolToken), "a disabled account is signed out");

        Assertions.assertEquals(200, asUser(bossToken, "/user/dave" + suffix).delete().getStatus());
        Assertions.assertEquals(403, adminOnlyStatus(daveToken));
        Assertions.assertEquals(200, adminOnlyStatus(bossToken));
    }

    @Test
    public void theUserListSaysWhoIsAnAdministratorAndWhy() {
        String bossToken = onlyAdministratorThrough(true);
        createUser("carol" + suffix, administratorsGroupName());
        createUser("erin" + suffix);
        String erinToken = clientUtil.login("erin" + suffix);

        JsonArray groups = asUser(bossToken, "/group").get(JsonObject.class).getJsonArray("groups");
        boolean seededGroupListed = false;
        for (JsonObject group : groups.getValuesAs(JsonObject.class)) {
            if (ADMINISTRATORS_GROUP_ID.equals(group.getString("id"))) {
                seededGroupListed = true;
                Assertions.assertEquals(administratorsGroupName(), group.getString("name"));
            }
        }
        Assertions.assertTrue(seededGroupListed, "the seeded group is found by its id");

        JsonObject boss = userListEntry(bossToken, boss());
        Assertions.assertTrue(boss.getBoolean("admin_effective"));
        Assertions.assertFalse(boss.getBoolean("admin"), "not through the account's own role");
        Assertions.assertEquals(List.of(ops()), strings(boss.getJsonArray("admin_groups")));

        JsonObject carol = userListEntry(bossToken, "carol" + suffix);
        Assertions.assertTrue(carol.getBoolean("admin_effective"));
        Assertions.assertEquals(List.of(administratorsGroupName()), strings(carol.getJsonArray("admin_groups")));

        JsonObject seededAdmin = userListEntry(bossToken, "admin");
        Assertions.assertTrue(seededAdmin.getBoolean("admin"), "the seeded account holds it through its role");

        JsonObject erin = userListEntry(bossToken, "erin" + suffix);
        Assertions.assertFalse(erin.getBoolean("admin_effective"));
        Assertions.assertEquals(List.of(), strings(erin.getJsonArray("admin_groups")));

        JsonObject guest = userListEntry(bossToken, "guest");
        Assertions.assertFalse(guest.getBoolean("admin_effective"));

        // Who holds the right, and through which group, is for administrators only.
        JsonObject seenByErin = userListEntry(erinToken, boss());
        Assertions.assertFalse(seenByErin.containsKey("admin_effective"));
        Assertions.assertFalse(seenByErin.containsKey("admin_groups"));
    }

    /**
     * Builds the fixture: {@code boss} is the only enabled administrator and holds the right through the
     * administrators group, directly, or when {@code nested} through {@link #ops()}, which sits inside it.
     * The seeded {@code admin} account keeps its administrator role but is disabled.
     *
     * @return the boss's session token, already proven to be an administrator's
     */
    private String onlyAdministratorThrough(boolean nested) {
        nextSuffix();
        if (nested) {
            clientUtil.createGroup(ops(), administratorsGroupName());
        }
        createUser(boss(), nested ? ops() : administratorsGroupName());
        writeDb(em -> {
            User admin = new UserDao().getById("admin");
            admin.setDisableDate(new Date());
            em.merge(admin);
            return null;
        });
        String bossToken = clientUtil.login(boss());
        Assertions.assertEquals(200, adminOnlyStatus(bossToken), "fixture: the boss is an administrator");
        return bossToken;
    }

    /** Writes what an older version may have left behind, bypassing today's checks. */
    private void olderData(java.util.function.Consumer<User> change) {
        writeDb(em -> {
            User guest = new UserDao().getById("guest");
            change.accept(guest);
            em.merge(guest);
            return null;
        });
    }

    private static void addGuestTo(String groupId) {
        UserGroup membership = new UserGroup();
        membership.setGroupId(groupId);
        membership.setUserId("guest");
        new GroupDao().addMember(membership);
    }

    /**
     * Signs in as the guest and proves it holds no administrator right: an administrator-only read is
     * refused, and a document another account keeps private stays unreadable, which the administrators'
     * ACL bypass would otherwise open. The user list says the same.
     */
    private void assertGuestHoldsNoAdministratorRight(String bossToken) {
        String erin = "erin" + suffix;
        createUser(erin);
        String privateDocument = clientUtil.createDocument(clientUtil.login(erin));
        Assertions.assertEquals(200, asUser(bossToken, "/document/" + privateDocument).get().getStatus(),
                "positive control: an administrator reads it through the bypass");

        String guestToken = guestToken(bossToken);
        Assertions.assertEquals("guest", asUser(guestToken, "/user").get(JsonObject.class).getString("username"),
                "the guest is signed in");
        Assertions.assertEquals(403, adminOnlyStatus(guestToken));
        Assertions.assertNotEquals(200, asUser(guestToken, "/document/" + privateDocument).get().getStatus());

        JsonObject guest = userListEntry(bossToken, "guest");
        Assertions.assertFalse(guest.getBoolean("admin_effective"));
        Assertions.assertEquals(List.of(), strings(guest.getJsonArray("admin_groups")));
    }

    private static String issueDeviceToken(String username) {
        String raw = DeviceTokenUtil.generateToken();
        TransactionUtil.handle(() -> {
            User user = new UserDao().getActiveByUsername(username);
            DeviceToken token = new DeviceToken();
            token.setUserId(user.getId());
            token.setName("Phone");
            token.setPlatform("ios");
            token.setTokenHash(ApiKeyBasedSecurityFilter.sha256Hex(raw));
            token.setPrefix(raw.substring(0, 12));
            token.setSignInDate(new Date());
            token.setCredentialEpoch(user.getCredentialEpoch());
            new DeviceTokenDao().create(token);
        });
        return raw;
    }

    private String nextSuffix() {
        suffix = String.valueOf(SEQUENCE.incrementAndGet());
        return suffix;
    }

    private void createUser(String username, String... groups) {
        // Fixture accounts are made by the seeded administrator, so they must exist before it is disabled.
        boolean adminDisabled = readDb(em -> new UserDao().getById("admin").getDisableDate() != null);
        if (adminDisabled) {
            writeDb(em -> {
                User admin = new UserDao().getById("admin");
                admin.setDisableDate(null);
                em.merge(admin);
                return null;
            });
        }
        clientUtil.createUser(username, groups);
        createdUsernames.add(username);
        if (adminDisabled) {
            writeDb(em -> {
                User admin = new UserDao().getById("admin");
                admin.setDisableDate(new Date());
                em.merge(admin);
                return null;
            });
        }
    }

    private String boss() {
        return "boss" + suffix;
    }

    private String ops() {
        return "ops" + suffix;
    }

    private String administratorsGroupName() {
        return readDb(em -> new GroupDao().getActiveById(ADMINISTRATORS_GROUP_ID).getName());
    }

    private String guestToken(String adminToken) {
        Assertions.assertEquals(200, asUser(adminToken, "/app/guest_login")
                .post(Entity.form(new Form().param("enabled", "true"))).getStatus());
        Response response = target().path("/user/login").request()
                .post(Entity.form(new Form().param("username", "guest")));
        Assertions.assertEquals(200, response.getStatus());
        return clientUtil.getAuthenticationCookie(response);
    }

    private int adminOnlyStatus(String token) {
        return asUser(token, ADMIN_ONLY).get().getStatus();
    }

    /** Groups one, two, ... {@code length} parent edges below the administrators group, top first. */
    private List<String> chainBelowTheAdministratorsGroup(int length) {
        nextSuffix();
        List<String> chain = new ArrayList<>();
        String parent = administratorsGroupName();
        for (int edge = 1; edge <= length; edge++) {
            String name = "chain" + suffix + "_" + edge;
            clientUtil.createGroup(name, parent);
            chain.add(name);
            parent = name;
        }
        return chain;
    }

    /** Makes an account the way directory sign-in does: it keeps the name it is given, whatever it is. */
    private void provisionUser(String username) {
        writeDb(em -> createProvisioned(username));
        createdUsernames.add(username);
    }

    private static String createProvisioned(String username) {
        User user = new User();
        user.setRoleId("user");
        user.setUsername(username);
        user.setPassword(UUID.randomUUID().toString());
        user.setLdap(true);
        user.setEmail("provisioned@example.com");
        user.setStorageQuota(1000000L);
        try {
            return new UserDao().create(user, "admin");
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private String groupId(String name) {
        return readDb(em -> new GroupDao().getActiveByName(name).getId());
    }

    private String userId(String username) {
        return readDb(em -> new UserDao().getActiveByUsername(username).getId());
    }

    private jakarta.ws.rs.client.Invocation.Builder asUser(String token, String path, String query, String value) {
        return target().path(path).queryParam(query, value).request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token);
    }

    private jakarta.ws.rs.client.Invocation.Builder asUser(String token, String path) {
        return target().path(path).request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token);
    }

    private List<String> members(String token, String groupName) {
        return strings(asUser(token, "/group/" + groupName).get(JsonObject.class).getJsonArray("members"));
    }

    private JsonObject userListEntry(String token, String username) {
        JsonArray users = asUser(token, "/user/list").get(JsonObject.class).getJsonArray("users");
        for (JsonObject user : users.getValuesAs(JsonObject.class)) {
            if (username.equals(user.getString("username"))) {
                return user;
            }
        }
        throw new AssertionError("no such user in the list: " + username);
    }

    private static List<String> strings(JsonArray array) {
        Assertions.assertNotNull(array);
        return array.getValuesAs(JsonString.class).stream().map(JsonString::getString).toList();
    }

    private static void assertRefused(Response response, String type) {
        Assertions.assertEquals(400, response.getStatus());
        JsonObject body = response.readEntity(JsonObject.class);
        Assertions.assertEquals(type, body.getString("type"));
    }

    private <T> T writeDb(Function<EntityManager, T> fn) {
        return inTransaction(fn, true);
    }

    private <T> T readDb(Function<EntityManager, T> fn) {
        return inTransaction(fn, false);
    }

    private static <T> T inTransaction(Function<EntityManager, T> fn, boolean commit) {
        EntityManager em = EMF.get().createEntityManager();
        ThreadLocalContext previous = ThreadLocalContext.get();
        ThreadLocalContext context = ThreadLocalContext.get();
        context.setEntityManager(em);
        try {
            em.getTransaction().begin();
            T result = fn.apply(em);
            if (commit) {
                em.getTransaction().commit();
            } else {
                em.getTransaction().rollback();
            }
            return result;
        } finally {
            if (em.isOpen()) {
                em.close();
            }
            if (previous != null) {
                previous.setEntityManager(null);
            }
        }
    }
}
