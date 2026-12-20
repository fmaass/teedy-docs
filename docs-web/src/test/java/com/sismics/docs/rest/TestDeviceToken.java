package com.sismics.docs.rest;

import com.sismics.docs.core.dao.DeviceTokenDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.model.jpa.DeviceToken;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.util.DeviceTokenUtil;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.docs.rest.util.LoginThrottleStore;
import com.sismics.security.UserPrincipal;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.ApiKeyBasedSecurityFilter;
import com.sismics.util.filter.DeviceTokenSecurityFilter;
import com.sismics.util.filter.SecurityFilter;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import com.sismics.util.totp.GoogleAuthenticator;
import jakarta.json.JsonObject;
import jakarta.persistence.EntityManager;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.Invocation;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.w3c.dom.Document;
import org.w3c.dom.NodeList;

import javax.xml.parsers.DocumentBuilderFactory;
import java.io.File;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Function;

/**
 * Requests that authenticate with a device token, through the real filters, on H2 and on PostgreSQL. No
 * endpoint issues a token yet, so the tests store them through the DAO.
 */
public class TestDeviceToken extends BaseJerseyTest {
    /** What ClientUtil gives every user. */
    private static final String PASSWORD = "Test1234";
    private static final long MINUTE = 60_000;
    private static final long LIFETIME = DeviceTokenSecurityFilter.TOKEN_LIFETIME_MS;

    /** A stored token and the value the device holds. */
    private record Issued(String id, String raw) {
    }

    private static Date ago(long millis) {
        return new Date(System.currentTimeMillis() - millis);
    }

    private static <T> T inTransaction(java.util.function.Supplier<T> work) {
        List<T> result = new ArrayList<>();
        TransactionUtil.handle(() -> result.add(work.get()));
        return result.get(0);
    }

    private static EntityManager em() {
        return ThreadLocalContext.get().getEntityManager();
    }

    private static void changeUser(String username, Consumer<User> change) {
        TransactionUtil.handle(() -> change.accept(new UserDao().getActiveByUsername(username)));
    }

    /** Stores a token of the user. The customizer runs on the managed row, so it can also set the dates. */
    private static Issued issue(String username, Consumer<DeviceToken> customizer) {
        return store(username, DeviceTokenUtil.generateToken(), customizer);
    }

    private static Issued store(String username, String raw, Consumer<DeviceToken> customizer) {
        return inTransaction(() -> {
            User user = new UserDao().getActiveByUsername(username);
            DeviceToken token = new DeviceToken();
            token.setUserId(user.getId());
            token.setName("Phone");
            token.setPlatform("ios");
            token.setTokenHash(ApiKeyBasedSecurityFilter.sha256Hex(raw));
            token.setPrefix(raw.substring(0, Math.min(raw.length(), 12)));
            token.setSignInDate(new Date());
            token.setCredentialEpoch(user.getCredentialEpoch());
            new DeviceTokenDao().create(token);
            customizer.accept(token);
            return new Issued(token.getId(), raw);
        });
    }

    private static Issued issue(String username) {
        return issue(username, token -> { });
    }

    /** The stored row, or null when there is none. */
    private static DeviceToken row(Issued token) {
        return inTransaction(() -> em().find(DeviceToken.class, token.id()));
    }

    private static Long lastUsed(Issued token) {
        Date date = row(token).getLastUsedDate();
        return date == null ? null : date.getTime();
    }

    private static long countRows(String table, String condition, String userId) {
        return inTransaction(() -> ((Number) em()
                .createNativeQuery("select count(*) from " + table + " where " + condition)
                .setParameter("userId", userId).getSingleResult()).longValue());
    }

    private Invocation.Builder request(String path, Issued token) {
        return bearer(path, token.raw());
    }

    private Invocation.Builder bearer(String path, String credential) {
        return target().path(path).request().header("Authorization", "Bearer " + credential);
    }

    private int status(Issued token) {
        try (Response response = request("/user", token).get()) {
            return response.getStatus();
        }
    }

    private void assertAccepted(String username, Issued token) {
        JsonObject user = request("/user", token).get(JsonObject.class);
        Assertions.assertFalse(user.getBoolean("anonymous"));
        Assertions.assertEquals(username, user.getString("username"));
    }

    private void assertRejected(Response response, String type) {
        Assertions.assertEquals(401, response.getStatus());
        Assertions.assertEquals(type, response.readEntity(JsonObject.class).getString("type"));
    }

    private void assertRejected(Issued token) {
        assertRejected(request("/user", token).get(), "AuthenticationFailed");
    }

    private static void withProperty(String name, String value, Runnable body) {
        String previous = System.getProperty(name);
        System.setProperty(name, value);
        try {
            body.run();
        } finally {
            if (previous == null) {
                System.clearProperty(name);
            } else {
                System.setProperty(name, previous);
            }
        }
    }

    // ---------------------------------------------------------------- accepted

    @Test
    public void aValidTokenAuthenticatesItsUser() {
        clientUtil.createUser("device_valid");
        Issued token = issue("device_valid");

        assertAccepted("device_valid", token);
        Long lastUsed = lastUsed(token);
        Assertions.assertNotNull(lastUsed, "the use is recorded");
        Assertions.assertTrue(lastUsed > System.currentTimeMillis() - MINUTE);

        JsonObject lowercase = target().path("/user").request()
                .header("Authorization", "bearer " + token.raw()).get(JsonObject.class);
        Assertions.assertEquals("device_valid", lowercase.getString("username"), "the scheme ignores case");
    }

    @Test
    public void aMutationNeedsNoCsrfToken() {
        clientUtil.createUser("device_csrf");
        Issued token = issue("device_csrf");
        String cookie = clientUtil.login("device_csrf");
        Entity<Form> form = Entity.form(new Form().param("locale", "de"));

        withProperty("docs.csrf_enforce", "true", () -> {
            Assertions.assertEquals(403, target().path("/user").request()
                    .cookie(TokenBasedSecurityFilter.COOKIE_NAME, cookie).post(form).getStatus(),
                    "control: enforcement is on");
            Assertions.assertEquals(200, request("/user", token).post(form).getStatus());
        });
        Assertions.assertEquals("de", request("/user", token).get(JsonObject.class).getString("locale"));
    }

    @Test
    public void aTokenJustInsideTheIdleLimitIsAcceptedAndExtended() {
        clientUtil.createUser("device_alive");
        Issued unused = issue("device_alive", token -> token.setCreateDate(ago(LIFETIME - MINUTE)));
        Issued used = issue("device_alive", token -> {
            token.setCreateDate(ago(3 * LIFETIME));
            token.setLastUsedDate(ago(LIFETIME - MINUTE));
        });

        assertAccepted("device_alive", unused);
        assertAccepted("device_alive", used);
        Assertions.assertTrue(lastUsed(used) > System.currentTimeMillis() - MINUTE, "the use extends the token");
    }

    // ---------------------------------------------------------------- rejected

    @Test
    public void unknownAndMalformedTokensAreRejected() {
        String unknown = DeviceTokenUtil.generateToken();
        for (String credential : List.of(unknown, unknown.toUpperCase().replace("TDDEV_", "tddev_"), "tddev_",
                "tddev_123", unknown + "0", "tddev_' or '1'='1")) {
            assertRejected(bearer("/user", credential).get(), "AuthenticationFailed");
        }
    }

    @Test
    public void aMalformedTokenIsRejectedEvenWhenItsHashIsStored() {
        clientUtil.createUser("device_malformed");
        String wellFormed = DeviceTokenUtil.generateToken();
        for (String raw : List.of("tddev_123", wellFormed + "0")) {
            assertRejected(store("device_malformed", raw, token -> { }));
        }
        assertAccepted("device_malformed", store("device_malformed", wellFormed, token -> { }));
    }

    @Test
    public void otherBearerValuesAreNotDeviceTokens() {
        JsonObject user = bearer("/user", "some-other-token").get(JsonObject.class);
        Assertions.assertTrue(user.getBoolean("anonymous"));
    }

    @Test
    public void aRevokedTokenIsRejectedAndTheOthersStayValid() {
        clientUtil.createUser("device_revoked");
        Issued revoked = issue("device_revoked");
        Issued other = issue("device_revoked");
        assertAccepted("device_revoked", revoked);

        TransactionUtil.handle(() -> new DeviceTokenDao().delete(revoked.id(),
                new UserDao().getActiveByUsername("device_revoked").getId()));

        assertRejected(revoked);
        assertAccepted("device_revoked", other);
    }

    @Test
    public void anIdleTokenIsRejected() {
        clientUtil.createUser("device_idle");
        // The clock moves on until the request, so these are at the limit or a moment past it. The exact
        // boundary is in TestDeviceTokenUtil.
        Issued unused = issue("device_idle", token -> token.setCreateDate(ago(LIFETIME)));
        Issued used = issue("device_idle", token -> {
            token.setCreateDate(ago(2 * LIFETIME));
            token.setLastUsedDate(ago(LIFETIME));
        });
        Issued longPast = issue("device_idle", token -> token.setCreateDate(ago(5 * LIFETIME)));
        Long before = lastUsed(used);

        assertRejected(unused);
        assertRejected(used);
        assertRejected(longPast);
        Assertions.assertNull(lastUsed(unused), "a rejected use is not recorded");
        Assertions.assertEquals(before, lastUsed(used));
        assertRejected(used);
    }

    @Test
    public void aPasswordChangeEndsTheToken() {
        clientUtil.createUser("device_password");
        Issued token = issue("device_password");
        assertAccepted("device_password", token);

        Response response = target().path("/user").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, clientUtil.login("device_password"))
                .post(Entity.form(new Form().param("current_password", "Test1234").param("password", "Test5678")));
        Assertions.assertEquals(200, response.getStatus());

        assertRejected(token);
        assertAccepted("device_password", issue("device_password"));
    }

    @Test
    public void aTokenOfAnotherEpochIsRejected() {
        clientUtil.createUser("device_epoch");
        Issued token = issue("device_epoch");
        TransactionUtil.handle(() -> em()
                .createNativeQuery("update T_DEVICE_TOKEN set DTK_CREDENTIALEPOCH_N = 999 where DTK_ID_C = :id")
                .setParameter("id", token.id()).executeUpdate());

        assertRejected(token);
    }

    @Test
    public void disablingTheUserEndsTheTokenForGood() {
        clientUtil.createUser("device_disabled");
        Issued token = issue("device_disabled");
        assertAccepted("device_disabled", token);

        setDisabled("device_disabled", true);
        assertRejected(token);
        setDisabled("device_disabled", false);
        assertRejected(token);
    }

    private void setDisabled(String username, boolean disabled) {
        Response response = target().path("/user/" + username).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, adminToken())
                .post(Entity.form(new Form().param("disabled", Boolean.toString(disabled))));
        Assertions.assertEquals(200, response.getStatus());
    }

    @Test
    public void aDisabledUserIsRejectedEvenAtTheSameEpoch() {
        clientUtil.createUser("device_disabled_epoch");
        Issued token = issue("device_disabled_epoch");
        changeUser("device_disabled_epoch", user -> user.setDisableDate(new Date()));

        assertRejected(token);
    }

    @Test
    public void anExternalAccountMustSignInAgainAfterOneLifetime() {
        clientUtil.createUser("device_oidc");
        clientUtil.createUser("device_ldap");
        clientUtil.createUser("device_local");
        changeUser("device_oidc", user -> {
            user.setOidcIssuer("https://idp.example.com");
            user.setOidcSubject("device-subject");
        });
        changeUser("device_ldap", user -> user.setLdap(true));

        for (String username : List.of("device_oidc", "device_ldap", "device_local")) {
            Issued old = issue(username, token -> {
                token.setCreateDate(ago(MINUTE));
                token.setLastUsedDate(ago(MINUTE));
                token.setSignInDate(ago(LIFETIME));
            });
            Issued recent = issue(username, token -> token.setSignInDate(ago(LIFETIME - MINUTE)));

            if (username.equals("device_local")) {
                assertAccepted(username, old);
            } else {
                assertRejected(old);
            }
            assertAccepted(username, recent);
        }
    }

    // ---------------------------------------------------------------- together with other credentials

    @Test
    public void aCookieOfTheSameUserIsNoConflict() {
        clientUtil.createUser("device_mixed");
        Issued token = issue("device_mixed");
        String cookie = clientUtil.login("device_mixed");

        Response response = request("/user", token).cookie(TokenBasedSecurityFilter.COOKIE_NAME, cookie).get();
        Assertions.assertEquals(200, response.getStatus());
        Assertions.assertEquals("device_mixed", response.readEntity(JsonObject.class).getString("username"));
        Assertions.assertNotNull(lastUsed(token), "the device token was the one used");
    }

    @Test
    public void aCookieOfAnotherUserIsAConflict() {
        clientUtil.createUser("device_conflict_a");
        clientUtil.createUser("device_conflict_b");
        Issued token = issue("device_conflict_a");
        String cookie = clientUtil.login("device_conflict_b");
        String userId = row(token).getUserId();
        String conflicts = "LOG_TYPE_C = 'AUTHENTICATION' and LOG_IDUSER_C = :userId";
        Assertions.assertEquals(0, countRows("T_AUDIT_LOG", conflicts, userId));

        assertRejected(request("/user", token).cookie(TokenBasedSecurityFilter.COOKIE_NAME, cookie).get(),
                "AuthenticationConflict");

        Assertions.assertEquals(1, countRows("T_AUDIT_LOG", conflicts, userId));
        Assertions.assertNull(lastUsed(token), "a refused request is not a use");
    }

    @Test
    public void aValidCookieDoesNotRescueAnInvalidToken() {
        clientUtil.createUser("device_rescue");
        String cookie = clientUtil.login("device_rescue");

        assertRejected(bearer("/user", DeviceTokenUtil.generateToken())
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, cookie).get(), "AuthenticationFailed");
    }

    @Test
    public void apiKeysStillWork() {
        clientUtil.createUser("device_apikey");
        String key = target().path("/apikey").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, clientUtil.login("device_apikey"))
                .put(Entity.form(new Form().param("name", "key")), JsonObject.class).getString("key");

        Assertions.assertEquals("device_apikey", bearer("/user", key).get(JsonObject.class).getString("username"));
    }

    /** The attributes a request has after the filter, and whether it went on to the next one. */
    private Map<String, Object> filter(Issued token, Map<String, Object> before) {
        Map<String, Object> attributes = new HashMap<>(before);
        HttpServletRequest request = (HttpServletRequest) Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[]{HttpServletRequest.class}, (proxy, method, args) -> switch (method.getName()) {
                    case "getHeader" -> "Authorization".equals(args[0]) ? "Bearer " + token.raw() : null;
                    case "getAttribute" -> attributes.get((String) args[0]);
                    case "setAttribute" -> {
                        attributes.put((String) args[0], args[1]);
                        yield null;
                    }
                    default -> throw new UnsupportedOperationException(method.getName());
                });
        TransactionUtil.handle(() -> {
            try {
                new DeviceTokenSecurityFilter().doFilter(request, null,
                        (passedRequest, passedResponse) -> attributes.put("passed", true));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        Assertions.assertEquals(true, attributes.get("passed"));
        return attributes;
    }

    @Test
    public void theDeviceAttributeIsSetOnlyWhenTheDeviceTokenWon() {
        clientUtil.createUser("device_attribute");
        Issued token = issue("device_attribute");
        String userId = row(token).getUserId();

        Map<String, Object> won = filter(token, Map.of());
        Assertions.assertEquals(token.id(), won.get(SecurityFilter.DEVICE_TOKEN_ID_ATTRIBUTE));
        Assertions.assertEquals(SecurityFilter.MECHANISM_DEVICE_TOKEN, won.get(SecurityFilter.AUTH_MECHANISM_ATTRIBUTE));
        Assertions.assertEquals(0L, won.get(SecurityFilter.AUTHORIZED_EPOCH_ATTRIBUTE));
        Assertions.assertNull(won.get(SecurityFilter.AUTH_TOKEN_ID_ATTRIBUTE));

        Map<String, Object> second = filter(token, Map.of(
                SecurityFilter.PRINCIPAL_ATTRIBUTE, new UserPrincipal(userId, "device_attribute"),
                SecurityFilter.AUTH_MECHANISM_ATTRIBUTE, "earlier"));
        Assertions.assertNull(second.get(SecurityFilter.DEVICE_TOKEN_ID_ATTRIBUTE));
        Assertions.assertEquals("earlier", second.get(SecurityFilter.AUTH_MECHANISM_ATTRIBUTE));
    }

    // ---------------------------------------------------------------- what a device token may not do

    @Test
    public void aDeviceTokenCannotCreateAnApiKey() {
        clientUtil.createUser("device_mint");
        Issued token = issue("device_mint");
        String userId = row(token).getUserId();
        Entity<Form> form = Entity.form(new Form().param("name", "key"));

        Response response = request("/apikey", token).put(form);
        Assertions.assertEquals(403, response.getStatus());
        Assertions.assertEquals("ForbiddenError", response.readEntity(JsonObject.class).getString("type"));
        Assertions.assertEquals(0, countRows("T_API_KEY", "APK_IDUSER_C = :userId", userId));

        Assertions.assertEquals(200, target().path("/apikey").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, clientUtil.login("device_mint")).put(form).getStatus(),
                "control: the user may create one in the browser");
    }

    @Test
    public void aDeviceTokenCannotChangeTheEmailAddress() {
        clientUtil.createUser("device_email");
        Issued token = issue("device_email");
        String cookie = clientUtil.login("device_email");
        String key = target().path("/apikey").request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, cookie)
                .put(Entity.form(new Form().param("name", "key")), JsonObject.class).getString("key");
        String original = email("device_email");

        for (String email : List.of("new@docs.com", "")) {
            Response response = request("/user", token)
                    .post(Entity.form(new Form().param("email", email).param("locale", "fr")));
            Assertions.assertEquals(403, response.getStatus());
            Assertions.assertEquals("ForbiddenError", response.readEntity(JsonObject.class).getString("type"));
        }
        Assertions.assertEquals(original, email("device_email"));
        Assertions.assertFalse(request("/user", token).get(JsonObject.class).containsKey("locale"),
                "nothing of the refused request is stored");

        Assertions.assertEquals(200, request("/user", token)
                .post(Entity.form(new Form().param("locale", "de"))).getStatus(), "without an address");
        Assertions.assertEquals(200, target().path("/user").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, cookie)
                .post(Entity.form(new Form().param("email", "cookie@docs.com"))).getStatus());
        Assertions.assertEquals("cookie@docs.com", email("device_email"));
        Assertions.assertEquals(200, bearer("/user", key)
                .post(Entity.form(new Form().param("email", "apikey@docs.com"))).getStatus());
        Assertions.assertEquals("apikey@docs.com", email("device_email"));
    }

    @Test
    public void aDeviceTokenCannotEnrollATwoFactorKey() {
        clientUtil.createUser("device_enroll");
        Issued token = issue("device_enroll");
        assertAccepted("device_enroll", token);

        assertForbidden(request("/user/enable_totp", token).post(Entity.form(new Form())));
        assertTwoFactorKeys("device_enroll", null, null);
    }

    @Test
    public void aDeviceTokenCannotActivateATwoFactorKey() {
        clientUtil.createUser("device_activate");
        String secret = enroll(clientUtil.login("device_activate"));
        Issued token = issue("device_activate");
        assertAccepted("device_activate", token);

        // The code is right, so nothing but the credential can be the reason
        assertForbidden(request("/user/totp/activate", token).post(code(secret)));
        assertTwoFactorKeys("device_activate", null, secret);
    }

    @Test
    public void aRefusedActivationDoesNotCountAsAnAttempt() {
        clientUtil.createUser("device_attempts");
        String cookie = clientUtil.login("device_attempts");
        String secret = enroll(cookie);
        Issued token = issue("device_attempts");
        assertAccepted("device_attempts", token);

        // The counter also knows the address, which every test shares
        LoginThrottleStore.getInstance().reset();
        try {
            for (int i = 0; i < LoginThrottleStore.getInstance().getMaxAttempts(); i++) {
                assertForbidden(request("/user/totp/activate", token).post(code(secret)));
            }
            Assertions.assertEquals(200, withCookie("/user/totp/activate", cookie).post(code(secret)).getStatus(),
                    "the user still has every attempt");
        } finally {
            LoginThrottleStore.getInstance().reset();
        }
    }

    @Test
    public void aCookieSessionCanEnrollAndActivateATwoFactorKey() {
        clientUtil.createUser("device_totp_cookie");
        String cookie = clientUtil.login("device_totp_cookie");
        enrollAndActivate("device_totp_cookie", path -> withCookie(path, cookie));
    }

    @Test
    public void anApiKeyCanEnrollAndActivateATwoFactorKey() {
        clientUtil.createUser("device_totp_key");
        String key = createApiKey(clientUtil.login("device_totp_key")).getString("key");
        enrollAndActivate("device_totp_key", path -> bearer(path, key));
    }

    @Test
    public void aDeviceTokenCannotTurnOffTheOwnSecondFactor() {
        createUserWithSecondFactor("device_off_own");
        Issued token = issue("device_off_own");
        assertAccepted("device_off_own", token);
        Account before = account("device_off_own");

        // The last two would answer differently if the password were looked at first
        for (Form form : List.of(new Form().param("password", PASSWORD), new Form().param("password", "Wrong1234"),
                new Form().param("password", ""), new Form())) {
            assertForbidden(request("/user/disable_totp", token).post(Entity.form(form)));
        }
        assertUnchanged("device_off_own", before);
    }

    // ---------------------------------------------------------------- no administrator rights

    @Test
    public void anAdministratorsDeviceTokenCannotAdminister() {
        List<AdminCall> calls = adminCalls("device_no_admin", adminToken());
        Issued token = issue("admin");
        assertAccepted("admin", token);
        List<String> before = administration("device_no_admin");

        try {
            Assertions.assertAll(calls.stream().map(call -> (Executable) () -> Assertions.assertEquals(403,
                    call.send(path -> request(path, token)).getStatus(), call.label())));
            Assertions.assertEquals(before, administration("device_no_admin"));
            assertPassword("device_no_admin", PASSWORD);
        } finally {
            turnOffSignInSettings();
        }
    }

    @Test
    public void aCookieSessionCanAdminister() {
        String admin = adminToken();
        administer("device_cookie_admin", admin, path -> withCookie(path, admin));
    }

    @Test
    public void anApiKeyCanAdminister() {
        String admin = adminToken();
        String key = createApiKey(admin).getString("key");
        administer("device_key_admin", admin, path -> bearer(path, key));
    }

    @Test
    public void anAdministratorsDeviceTokenChangesTheContentOfEveryUser() {
        clientUtil.createUser("device_author");
        clientUtil.createUser("device_stranger");
        clientUtil.createUser("device_admin_2", "administrators");
        String author = clientUtil.login("device_author");
        Issued stranger = issue("device_stranger");
        assertAccepted("device_stranger", stranger);

        // The first is an administrator by its name, the second by its group
        for (String username : List.of("admin", "device_admin_2")) {
            Issued token = issue(username);
            Function<String, Invocation.Builder> device = path -> request(path, token);
            assertAccepted(username, token);
            String document = createDocument(path -> withCookie(path, author), "Original");
            String tag = createTag(author, "DeviceTag-" + username);

            assertCannotChange(path -> request(path, stranger), document);
            Assertions.assertEquals("Original", title(document, author));

            Assertions.assertEquals(200,
                    post(device, "/document/" + document, "title=Changed&language=eng").getStatus());
            Assertions.assertEquals("Changed", title(document, author));

            String share = put(device, "/share", "id=" + document).readEntity(JsonObject.class).getString("id");
            Assertions.assertEquals(1, countRows("T_ACL", "ACL_DELETEDATE_D is null and ACL_PERM_C = 'READ'"
                    + " and ACL_SOURCEID_C = '" + document + "' and ACL_TARGETID_C = :userId", share));

            Assertions.assertEquals(200,
                    post(device, "/tag/" + tag, "name=DeviceChanged-" + username + "&color=%23000000").getStatus());
            Assertions.assertEquals("DeviceChanged-" + username,
                    withCookie("/tag/" + tag, author).get(JsonObject.class).getString("name"));

            Assertions.assertEquals(200, device.apply("/document/" + document).delete().getStatus());
            Assertions.assertEquals(404, withCookie("/document/" + document, author).get().getStatus());
        }
    }

    @Test
    public void aDeviceTokenFollowsTheWritePermissionOfAGroup() {
        clientUtil.createGroup("device_writers");
        clientUtil.createUser("device_owner");
        clientUtil.createUser("device_member", "device_writers");
        String owner = clientUtil.login("device_owner");
        String document = createDocument(path -> withCookie(path, owner), "Original");
        Issued token = issue("device_member");
        assertAccepted("device_member", token);
        assertCannotChange(path -> request(path, token), document);

        String group = grantToGroup(owner, document, "READ");
        assertCannotChange(path -> request(path, token), document);
        Assertions.assertEquals(group, grantToGroup(owner, document, "WRITE"));
        Assertions.assertEquals(200, post(path -> request(path, token), "/document/" + document,
                "title=Changed&language=eng").getStatus());
        Assertions.assertEquals("Changed", title(document, owner));

        Assertions.assertEquals(200,
                withCookie("/acl/" + document + "/WRITE/" + group, owner).delete().getStatus());
        assertCannotChange(path -> request(path, token), document);
        Assertions.assertEquals("Changed", title(document, owner));
        Assertions.assertEquals(200, request("/document/" + document, token).get().getStatus(),
                "control: the read permission is still there");
    }

    /** Returns the ID of the group. */
    private String grantToGroup(String cookie, String document, String perm) {
        return put(path -> withCookie(path, cookie), "/acl",
                "source=" + document + "&perm=" + perm + "&target=device_writers&type=GROUP")
                .readEntity(JsonObject.class).getString("id");
    }

    private String title(String document, String cookie) {
        return withCookie("/document/" + document, cookie).get(JsonObject.class).getString("title");
    }

    private static void assertCannotChange(Function<String, Invocation.Builder> caller, String document) {
        assertRefused("update", post(caller, "/document/" + document, "title=Taken&language=eng"));
        assertRefused("share", put(caller, "/share", "id=" + document));
        assertRefused("delete", caller.apply("/document/" + document).delete());
    }

    @Test
    public void anAdministratorsDeviceTokenWithdrawsOnlyOwnFilters() {
        clientUtil.createUser("device_filter");
        String author = clientUtil.login("device_filter");
        String foreign = publishFilter(path -> withCookie(path, author), "Foreign");
        Issued token = issue("admin");
        assertAccepted("admin", token);

        assertForbidden(request("/savedfilter/" + foreign + "/publish", token).delete());
        Assertions.assertEquals(1,
                countRows("T_SAVED_FILTER", "SFL_PUBLISHDATE_D is not null and SFL_ID_C = :userId", foreign));

        String own = publishFilter(path -> request(path, token), "Own");
        Assertions.assertEquals(200, request("/savedfilter/" + own + "/publish", token).delete().getStatus());
        Assertions.assertEquals(200,
                withCookie("/savedfilter/" + foreign + "/publish", adminToken()).delete().getStatus(), "control");
    }

    /** A request that needs the administrator right and is valid otherwise. A null body means GET. */
    private record AdminCall(String label, String method, String path, String body) {
        Response send(Function<String, Invocation.Builder> caller) {
            Invocation.Builder request = caller.apply(path);
            return body == null ? request.get() : request.method(method, form(body));
        }
    }

    /** Creates the user whose account the calls are about, and what else they need. */
    private List<AdminCall> adminCalls(String username, String admin) {
        createUserWithSecondFactor(username);
        String tag = createTag(admin, username);
        List<AdminCall> calls = new ArrayList<>(List.of(
                new AdminCall("create a user", "PUT", "/user", "username=" + username + "_new&password=" + PASSWORD
                        + "&email=new%40docs.com&storage_quota=1000"),
                new AdminCall("add a group member", "PUT", "/group/administrators", "username=" + username),
                new AdminCall("read the mail settings", "GET", "/app/config_smtp", null),
                new AdminCall("mail settings", "POST", "/app/config_smtp", "hostname=" + username),
                new AdminCall("LDAP settings", "POST", "/app/config_ldap", "enabled=true&host=localhost&port=1"
                        + "&usessl=false&admin_dn=uid%3Dadmin&admin_password=secret&base_dn=o%3D" + username
                        + "&filter=%28uid%3DUSERNAME%29&default_email=ldap%40docs.com&default_storage=1000"),
                new AdminCall("OIDC settings", "POST", "/app/config_oidc", "enabled=true&issuer=http%3A%2F%2Flocalhost%3A1"
                        + "&client_id=" + username + "&client_secret=secret&redirect_uri=http%3A%2F%2Flocalhost%2Fcallback"
                        + "&scope=openid&username_claim=name&email_claim=email"),
                new AdminCall("guest login", "POST", "/app/guest_login", "enabled=true"),
                new AdminCall("vocabulary", "PUT", "/vocabulary",
                        "name=" + username.replace('_', '-') + "&value=Value&order=0"),
                new AdminCall("metadata", "PUT", "/metadata", "name=" + username + "&type=STRING"),
                new AdminCall("document type", "PUT", "/documenttype", "name=" + username),
                new AdminCall("tag rule", "PUT", "/tagmatchrule",
                        "tag_id=" + tag + "&rule_type=TITLE_REGEX&pattern=" + username + "&order=1"),
                // An address reserved for documentation, and an event that no test here raises
                new AdminCall("webhook", "PUT", "/webhook", "event=FILE_DELETED&url=http%3A%2F%2F192.0.2.1%2F"),
                new AdminCall("turn off a second factor", "POST", "/user/" + username + "/disable_totp", "")));
        // A field without a value, also in front of one with a value, must not be a way around the refusal
        for (String update : List.of("password=Other1234", "password=", "password&password=Other1234", "password",
                "email=new%40docs.com", "email=", "email&email=new%40docs.com", "email")) {
            calls.add(new AdminCall("update " + update, "POST", "/user/" + username,
                    update + "&storage_quota=2000&disabled=true"));
        }
        calls.add(new AdminCall("update neither", "POST", "/user/" + username, "storage_quota=3000&disabled=true"));
        return calls;
    }

    private void administer(String username, String admin, Function<String, Invocation.Builder> caller) {
        List<AdminCall> calls = adminCalls(username, admin);
        try {
            Assertions.assertAll(calls.stream().map(call -> (Executable) () -> Assertions.assertEquals(200,
                    call.send(caller).getStatus(), call.label())));
            Account changed = account(username);
            Assertions.assertNull(changed.totpKey());
            Assertions.assertEquals(3000L, changed.storageQuota());
            Assertions.assertTrue(changed.disabled());
        } finally {
            turnOffSignInSettings();
        }
    }

    /** The tests of this class share a database, and these settings change how they sign in. */
    private static void turnOffSignInSettings() {
        ddl("update T_CONFIG set CFG_VALUE_C = 'false' where CFG_ID_C in ('LDAP_ENABLED', 'OIDC_ENABLED', 'GUEST_LOGIN')");
    }

    /** Everything the calls of an administrator could have changed. */
    private static List<String> administration(String username) {
        List<String> state = new ArrayList<>();
        TransactionUtil.handle(() -> {
            for (String table : List.of("T_CONFIG", "T_GROUP", "T_USER_GROUP", "T_VOCABULARY", "T_METADATA",
                    "T_DOCUMENT_TYPE",
                    "T_TAG_MATCH_RULE", "T_WEBHOOK")) {
                for (Object row : em().createNativeQuery("select * from " + table).getResultList()) {
                    state.add(table + Arrays.toString((Object[]) row));
                }
            }
            for (Object row : em().createNativeQuery("select USE_ID_C, USE_USERNAME_C from T_USER").getResultList()) {
                state.add(Arrays.toString((Object[]) row));
            }
        });
        state.sort(null);
        state.add(account(username).toString());
        return state;
    }

    private static Entity<String> form(String body) {
        return Entity.entity(body, MediaType.APPLICATION_FORM_URLENCODED_TYPE);
    }

    private static Response post(Function<String, Invocation.Builder> caller, String path, String body) {
        return caller.apply(path).post(form(body));
    }

    private static Response put(Function<String, Invocation.Builder> caller, String path, String body) {
        return caller.apply(path).put(form(body));
    }

    private static String createDocument(Function<String, Invocation.Builder> caller, String title) {
        return put(caller, "/document", "title=" + title + "&language=eng").readEntity(JsonObject.class).getString("id");
    }

    private String createTag(String cookie, String name) {
        return put(path -> withCookie(path, cookie), "/tag", "name=" + name + "&color=%23ff0000")
                .readEntity(JsonObject.class).getString("id");
    }

    private static String publishFilter(Function<String, Invocation.Builder> caller, String name) {
        String id = put(caller, "/savedfilter", "name=" + name + "&query=search%3Dinvoice")
                .readEntity(JsonObject.class).getString("id");
        Assertions.assertEquals(200, post(caller, "/savedfilter/" + id + "/publish", "").getStatus());
        return id;
    }

    /** Refused in the way the route refuses a user without the permission. */
    private static void assertRefused(String label, Response response) {
        int status = response.getStatus();
        Assertions.assertTrue(status == 403 || status == 404, label + " answered " + status);
    }

    @Test
    public void aCookieSessionCanTurnOffASecondFactorAndUpdateAnAccount() {
        String own = createUserWithSecondFactor("device_off_cookie");
        String admin = adminToken();
        turnOffAndUpdate("device_off_cookie", path -> withCookie(path, own), path -> withCookie(path, admin));
    }

    @Test
    public void anApiKeyCanTurnOffASecondFactorAndUpdateAnAccount() {
        String own = createApiKey(createUserWithSecondFactor("device_off_key")).getString("key");
        String admin = adminToken();
        JsonObject adminKey = createApiKey(admin);
        try {
            turnOffAndUpdate("device_off_key", path -> bearer(path, own),
                    path -> bearer(path, adminKey.getString("key")));
        } finally {
            // Another test expects that the administrator has none
            withCookie("/apikey/" + adminKey.getString("id"), admin).delete().close();
        }
    }

    private Invocation.Builder withCookie(String path, String cookie) {
        return target().path(path).request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, cookie);
    }

    private JsonObject createApiKey(String cookie) {
        return withCookie("/apikey", cookie).put(Entity.form(new Form().param("name", "key")), JsonObject.class);
    }

    /** Starts an enrollment in the browser and returns the pending secret. */
    private String enroll(String cookie) {
        return withCookie("/user/enable_totp", cookie)
                .post(Entity.form(new Form()), JsonObject.class).getString("secret");
    }

    private void enrollAndActivate(String username, Function<String, Invocation.Builder> caller) {
        String secret = caller.apply("/user/enable_totp")
                .post(Entity.form(new Form()), JsonObject.class).getString("secret");
        assertTwoFactorKeys(username, null, secret);
        Assertions.assertEquals(200, caller.apply("/user/totp/activate").post(code(secret)).getStatus());
        assertTwoFactorKeys(username, secret, null);
    }

    /** Returns the session cookie of the new user. */
    private String createUserWithSecondFactor(String username) {
        clientUtil.createUser(username);
        String cookie = clientUtil.login(username);
        enrollAndActivate(username, path -> withCookie(path, cookie));
        return cookie;
    }

    /** What a device token may not do, done by a caller that may. */
    private void turnOffAndUpdate(String username, Function<String, Invocation.Builder> own,
            Function<String, Invocation.Builder> admin) {
        Assertions.assertEquals(200, own.apply("/user/disable_totp")
                .post(Entity.form(new Form().param("password", PASSWORD))).getStatus());
        assertTwoFactorKeys(username, null, null);

        enrollAndActivate(username, own);
        Assertions.assertEquals(200, admin.apply("/user/" + username + "/disable_totp")
                .post(Entity.form(new Form())).getStatus());
        assertTwoFactorKeys(username, null, null);

        Assertions.assertEquals(200, admin.apply("/user/" + username).post(Entity.form(
                new Form().param("password", "Other1234").param("email", "changed@docs.com"))).getStatus());
        Assertions.assertEquals("changed@docs.com", account(username).email());
        assertPassword(username, "Other1234");
    }

    private static Entity<Form> code(String secret) {
        // The server accepts the next code too, and never the code 0
        long step = System.currentTimeMillis() / 30_000;
        int code = new GoogleAuthenticator().calculateCode(secret, step);
        if (code == 0) {
            code = new GoogleAuthenticator().calculateCode(secret, step + 1);
        }
        Assertions.assertNotEquals(0, code);
        return Entity.form(new Form().param("code", Integer.toString(code)));
    }

    /** What the refused requests must leave as it is. */
    private record Account(String totpKey, String pendingTotpKey, String email, String passwordHash,
            Long storageQuota, boolean disabled) {
    }

    private static Account account(String username) {
        User user = inTransaction(() -> new UserDao().getActiveByUsername(username));
        return new Account(user.getTotpKey(), user.getTotpKeyPending(), user.getEmail(), user.getPassword(),
                user.getStorageQuota(), user.getDisableDate() != null);
    }

    private static void assertUnchanged(String username, Account before) {
        Assertions.assertEquals(before, account(username));
        Assertions.assertNotNull(before.totpKey(), "control: the second factor is on");
        assertPassword(username, PASSWORD);
    }

    private static void assertPassword(String username, String password) {
        Assertions.assertTrue(inTransaction(() -> new UserDao().authenticate(username, password) != null),
                "the password is valid");
    }

    private static void assertForbidden(Response response) {
        Assertions.assertEquals(403, response.getStatus());
        Assertions.assertEquals("ForbiddenError", response.readEntity(JsonObject.class).getString("type"));
    }

    private static void assertTwoFactorKeys(String username, String active, String pending) {
        User user = inTransaction(() -> new UserDao().getActiveByUsername(username));
        Assertions.assertEquals(active, user.getTotpKey(), "the active key");
        Assertions.assertEquals(pending, user.getTotpKeyPending(), "the pending key");
    }

    private static String email(String username) {
        return inTransaction(() -> new UserDao().getActiveByUsername(username).getEmail());
    }

    // ---------------------------------------------------------------- the stored row

    @Test
    public void theRowDoesNotContainTheToken() {
        clientUtil.createUser("device_row");
        Issued token = issue("device_row");
        assertAccepted("device_row", token);

        Object[] row = inTransaction(() -> (Object[]) em()
                .createNativeQuery("select * from T_DEVICE_TOKEN where DTK_ID_C = :id")
                .setParameter("id", token.id()).getSingleResult());
        String stored = Arrays.toString(row);
        Assertions.assertTrue(stored.contains(ApiKeyBasedSecurityFilter.sha256Hex(token.raw())), "control");
        Assertions.assertFalse(stored.contains(token.raw().substring("tddev_".length())));
        Assertions.assertFalse(stored.contains(token.raw().substring(13)), "only the first characters are kept");
    }

    @Test
    public void aFailedRequestIsNotRecorded() {
        clientUtil.createUser("device_failed");
        Issued token = issue("device_failed");

        Assertions.assertEquals(404, request("/document/00000000-0000-0000-0000-000000000000", token).get().getStatus());
        Assertions.assertNull(lastUsed(token));
        Assertions.assertEquals(200, status(token));
        Assertions.assertNotNull(lastUsed(token), "control");
    }

    @Test
    public void aFailingWriteDoesNotFailTheRequest() {
        clientUtil.createUser("device_broken");
        Issued token = issue("device_broken");

        // The row stays readable, only the write of the date is refused. Rows of other tests may have a
        // date, so the constraint names this token.
        ddl("alter table T_DEVICE_TOKEN add constraint CK_TEST_DTK check (DTK_LASTUSEDDATE_D is null or DTK_ID_C <> '"
                + token.id() + "')");
        try {
            assertAccepted("device_broken", token);
            Assertions.assertNull(lastUsed(token));
        } finally {
            ddl("alter table T_DEVICE_TOKEN drop constraint CK_TEST_DTK");
        }
        assertAccepted("device_broken", token);
        Assertions.assertNotNull(lastUsed(token), "control: the write works again");
    }

    private static void ddl(String statement) {
        TransactionUtil.handle(() -> em().createNativeQuery(statement).executeUpdate());
    }

    @Test
    public void twentyConcurrentRequestsSucceedAndTouchNoOtherToken() throws Exception {
        clientUtil.createUser("device_grid");
        clientUtil.createUser("device_grid_other");
        Issued token = issue("device_grid");
        Issued sameUser = issue("device_grid", other -> other.setLastUsedDate(ago(30 * MINUTE)));
        Issued otherUser = issue("device_grid_other", other -> other.setLastUsedDate(ago(30 * MINUTE)));
        Issued expired = issue("device_grid", other -> {
            other.setCreateDate(ago(2 * LIFETIME));
            other.setLastUsedDate(ago(LIFETIME + MINUTE));
        });
        List<Long> others = List.of(lastUsed(sameUser), lastUsed(otherUser), lastUsed(expired));

        int threads = 20;
        CyclicBarrier barrier = new CyclicBarrier(threads);
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        try {
            List<Future<Integer>> results = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                results.add(pool.submit(() -> {
                    barrier.await(30, TimeUnit.SECONDS);
                    return status(token);
                }));
            }
            for (Future<Integer> result : results) {
                Assertions.assertEquals(200, result.get(60, TimeUnit.SECONDS));
            }
        } finally {
            pool.shutdownNow();
        }

        // That the twenty writes change one row in total is in TestDeviceTokenDao.
        Assertions.assertNotNull(lastUsed(token));
        Assertions.assertEquals(others, List.of(lastUsed(sameUser), lastUsed(otherUser), lastUsed(expired)));
    }

    // ---------------------------------------------------------------- deletion of the user

    @Test
    public void aDeviceTokenCannotDeleteTheAccount() {
        clientUtil.createUser("device_delete_self");
        Issued token = issue("device_delete_self");
        String cookie = clientUtil.login("device_delete_self");

        assertForbidden(request("/user", token).delete());
        assertAccepted("device_delete_self", token);

        Assertions.assertEquals(200, withCookie("/user", cookie).delete().getStatus(),
                "control: the user may do so in the browser");
        assertRejected(token);
    }

    @Test
    public void deletingTheUserEndsTheTokenAndTheCodes() {
        clientUtil.createUser("device_deleted");
        Issued token = issue("device_deleted");
        String userId = row(token).getUserId();
        insertCode(userId);
        String adminToken = adminToken();

        Assertions.assertEquals(200, target().path("/user/device_deleted").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, adminToken).delete().getStatus());

        assertRejected(token);
        Assertions.assertEquals(0,
                countRows("T_DEVICE_TOKEN", "DTK_IDUSER_C = :userId and DTK_DELETEDATE_D is null", userId));
        Assertions.assertEquals(0, countRows("T_DEVICE_CODE", "DCD_IDUSER_C = :userId", userId));
    }

    @Test
    public void theStorageCleanupRemovesRowsOfDeletedUsersOnly() {
        clientUtil.createUser("device_cleanup");
        Issued kept = issue("device_cleanup");
        Issued revoked = issue("device_cleanup", token -> token.setDeleteDate(new Date()));
        String userId = row(kept).getUserId();
        insertCode(userId);
        // Left behind by a user that no longer exists
        Issued orphan = issue("device_cleanup", token -> token.setUserId("device-no-such-user"));
        insertCode("device-no-such-user");

        Assertions.assertEquals(200, target().path("/app/batch/clean_storage").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, adminToken())
                .post(Entity.form(new Form())).getStatus());

        Assertions.assertNull(row(orphan));
        Assertions.assertNull(row(revoked));
        Assertions.assertEquals(0, countRows("T_DEVICE_CODE", "DCD_IDUSER_C = :userId", "device-no-such-user"));
        Assertions.assertEquals(1, countRows("T_DEVICE_CODE", "DCD_IDUSER_C = :userId", userId));
        assertAccepted("device_cleanup", kept);
    }

    private static void insertCode(String userId) {
        TransactionUtil.handle(() -> em().createNativeQuery("insert into T_DEVICE_CODE (DCD_ID_C, DCD_CODEHASH_C,"
                        + " DCD_IDUSER_C, DCD_CHALLENGE_C, DCD_REDIRECTURI_C, DCD_SIGNINDATE_D, DCD_CREATEDATE_D,"
                        + " DCD_CREDENTIALEPOCH_N) values (:id, :hash, :userId, 'challenge',"
                        + " 'org.example.app:/signin', :date, :date, 0)")
                .setParameter("id", java.util.UUID.randomUUID().toString())
                .setParameter("hash", "hash-" + java.util.UUID.randomUUID())
                .setParameter("userId", userId)
                .setParameter("date", new Date())
                .executeUpdate());
    }

    // ---------------------------------------------------------------- the deployed filter chain

    /** The test server registers its own filters, so the real registration needs a look of its own. */
    @Test
    public void webXmlRunsTheFilterBetweenTheApiKeyAndTheCookie() throws Exception {
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false);
        Document webXml = factory.newDocumentBuilder().parse(new File("src/main/webapp/WEB-INF/web.xml"));

        List<String> order = new ArrayList<>();
        NodeList mappings = webXml.getElementsByTagName("filter-mapping");
        for (int i = 0; i < mappings.getLength(); i++) {
            order.add(((org.w3c.dom.Element) mappings.item(i)).getElementsByTagName("filter-name").item(0)
                    .getTextContent().trim());
        }
        int device = order.indexOf("deviceTokenSecurityFilter");
        Assertions.assertTrue(device > 0, () -> "not mapped: " + order);
        Assertions.assertEquals("apiKeyBasedSecurityFilter", order.get(device - 1));
        Assertions.assertEquals("tokenBasedSecurityFilter", order.get(device + 1));

        NodeList classes = webXml.getElementsByTagName("filter-class");
        List<String> names = new ArrayList<>();
        for (int i = 0; i < classes.getLength(); i++) {
            names.add(classes.item(i).getTextContent().trim());
        }
        Assertions.assertTrue(names.contains(DeviceTokenSecurityFilter.class.getName()));
    }
}
