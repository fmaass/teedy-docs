package com.sismics.docs.rest;

import com.sismics.docs.core.model.jpa.AuthenticationToken;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.Date;

/**
 * The sign-in date of a browser session: set by the sign-in, kept when the session is renewed or replaced.
 */
public class TestSessionSignInDate extends BaseJerseyTest {
    private static final long MINUTE = 60_000;
    private static final long DAY = 24 * 60 * MINUTE;
    /** Old enough for the renewal, which happens in the last 30 days. */
    private static final long RENEWABLE = TokenBasedSecurityFilter.TOKEN_LONG_LIFETIME * 1000L - 10 * DAY;

    private static Date ago(long millis) {
        return new Date(System.currentTimeMillis() - millis);
    }

    private static AuthenticationToken session(String id) {
        AuthenticationToken[] session = new AuthenticationToken[1];
        TransactionUtil.handle(() -> session[0] =
                ThreadLocalContext.get().getEntityManager().find(AuthenticationToken.class, id));
        return session[0];
    }

    private static void setDates(String id, Date creationDate, Date signInDate) {
        TransactionUtil.handle(() -> {
            AuthenticationToken session =
                    ThreadLocalContext.get().getEntityManager().find(AuthenticationToken.class, id);
            session.setCreationDate(creationDate);
            session.setSignInDate(signInDate);
        });
    }

    private String username(String session) {
        return target().path("/user").request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, session)
                .get(JsonObject.class).getString("username");
    }

    private String changePassword(String session, String from, String to) {
        Response response = target().path("/user").request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, session)
                .post(Entity.form(new Form().param("current_password", from).param("password", to)));
        Assertions.assertEquals(200, response.getStatus());
        String rotated = clientUtil.getAuthenticationCookie(response);
        Assertions.assertNotNull(rotated);
        Assertions.assertNotEquals(session, rotated);
        return rotated;
    }

    @Test
    public void aSignInSetsTheDate() {
        clientUtil.createUser("signin_login");
        Date signInDate = session(clientUtil.login("signin_login")).getSignInDate();

        Assertions.assertNotNull(signInDate);
        Assertions.assertTrue(signInDate.getTime() > System.currentTimeMillis() - MINUTE);
    }

    @Test
    public void aRenewedSessionKeepsTheDate() {
        clientUtil.createUser("signin_renewed");
        String id = clientUtil.login("signin_renewed", "Test1234", true);
        Date signInDate = ago(200 * DAY);
        setDates(id, ago(RENEWABLE), signInDate);

        Assertions.assertEquals("signin_renewed", username(id));

        Assertions.assertTrue(session(id).getCreationDate().getTime() > System.currentTimeMillis() - MINUTE,
                "control: the session was renewed");
        Assertions.assertEquals(signInDate, session(id).getSignInDate());
    }

    @Test
    public void aRenewedSessionFromBeforeTheColumnKeepsItsCreationDateAsTheDate() {
        clientUtil.createUser("signin_legacy");
        String id = clientUtil.login("signin_legacy", "Test1234", true);
        Date creationDate = ago(RENEWABLE);
        setDates(id, creationDate, null);
        Assertions.assertEquals(creationDate, session(id).getSignInDateOrCreationDate());

        Assertions.assertEquals("signin_legacy", username(id));

        Assertions.assertTrue(session(id).getCreationDate().getTime() > System.currentTimeMillis() - MINUTE,
                "control: the session was renewed");
        Assertions.assertEquals(creationDate, session(id).getSignInDateOrCreationDate());
    }

    @Test
    public void aRotatedSessionKeepsTheDate() {
        clientUtil.createUser("signin_rotated");
        String id = clientUtil.login("signin_rotated");
        Date signInDate = ago(5 * DAY);
        setDates(id, ago(MINUTE), signInDate);

        String rotated = changePassword(id, "Test1234", "Test5678");
        Assertions.assertEquals(signInDate, session(rotated).getSignInDate());

        Date creationDate = ago(MINUTE);
        setDates(rotated, creationDate, null);
        String again = changePassword(rotated, "Test5678", "Test9012");
        Assertions.assertEquals(creationDate, session(again).getSignInDate(),
                "without a date, the creation date counts");
    }
}
