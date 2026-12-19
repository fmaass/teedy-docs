package com.sismics.docs.rest;

import com.sismics.docs.rest.OpenApiConformance.LiveResponse;
import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.Json;
import jakarta.json.JsonObject;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.Invocation;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.DynamicTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestFactory;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.List;
import java.util.function.Function;
import java.util.stream.Stream;

/**
 * Sends one real request per registered case and compares the answer with the published OpenAPI document,
 * {@code public/apidoc/openapi.json}.
 *
 * <p>To cover an operation, describe its responses in the document, mark it with
 * {@code "x-conformance": true} and add a {@link Case} here. An optional property is only checked while
 * the server sends it, so each shape a response can take needs its own case.</p>
 */
public class TestOpenApiConformance extends BaseJerseyTest {

    private List<Case> cases() {
        return Stream.of(appCases(), userCases()).flatMap(List::stream).toList();
    }

    // commit_id and global_storage_quota depend on the build and the environment, so no case can turn
    // them on. -Dbuild.commit=<sha> and DOCS_GLOBAL_QUOTA=<bytes> on the Maven run put them in "default".
    private List<Case> appCases() {
        return List.of(
                // Optional in the document, because older servers do not send it; this server always does
                new Case("GET /app", "default", WebTarget::request).showing("/capabilities/0"),
                new Case("GET /app", "with footer links", api -> {
                    postAsAdmin("/app/footer_links", new Form()
                            .param("links", "[{\"label\":\"Imprint\",\"url\":\"https://example.com/imprint\"}]"));
                    return api.request();
                }).showing("/footer_links/0"));
    }

    private List<Case> userCases() {
        return List.of(
                new Case("GET /user", "anonymous", WebTarget::request).showing("/is_default_password"),
                new Case("GET /user", "administrator", api -> as(adminToken(), api))
                        .showing("/base_functions/0", "/groups/0"),
                new Case("GET /user", "user without preferences", api -> {
                    clientUtil.createUser("conformance_plain");
                    return as(clientUtil.login("conformance_plain"), api);
                }).showing("/username"),
                new Case("GET /user", "user with preferences", api -> {
                    clientUtil.createUser("conformance_prefs");
                    String token = clientUtil.login("conformance_prefs");
                    assertOk(as(token, target().path("/user"))
                            .post(Entity.form(new Form().param("locale", "de").param("dark_mode", "true"))));
                    return as(token, api);
                }).showing("/locale", "/dark_mode"),
                new Case("POST /user/login", "valid password", WebTarget::request)
                        .sending(new Form().param("username", "admin").param("password", "admin")));
    }

    @TestFactory
    public Stream<DynamicTest> liveResponsesConform() throws IOException {
        OpenApiConformance spec = OpenApiConformance.ofPublishedSpec();
        return cases().stream().map(registered -> DynamicTest.dynamicTest(
                registered.operation() + ", " + registered.shape(), () -> verify(spec, registered)));
    }

    @Test
    public void publishedSpecIsConsistent() throws IOException {
        OpenApiConformance spec = OpenApiConformance.ofPublishedSpec();
        Assertions.assertEquals(List.of(), spec.findBrokenReferences());
        Assertions.assertEquals(List.of(),
                spec.findRegistrationProblems(cases().stream().map(Case::operation).toList()));
    }

    /** The other cases are all positive, so this one proves that the live comparison can fail. */
    @Test
    public void liveResponseFailsAgainstAWrongSpec() throws IOException {
        OpenApiConformance wrong = new OpenApiConformance("""
                {"paths": {"/app": {"get": {"responses": {"200": {"content": {"application/json": {
                  "schema": {"type": "object", "properties": {"current_version": {"type": "integer"}}}}}}}}}}}
                """);
        AssertionError failure = Assertions.assertThrows(AssertionError.class,
                () -> verify(wrong, new Case("GET /app", "wrong spec", WebTarget::request)));
        Assertions.assertTrue(failure.getMessage().contains("GET /app 200: $.current_version: string found")
                && failure.getMessage().contains("GET /app 200: $.min_version: the property is not declared"),
                failure::getMessage);
    }

    private void verify(OpenApiConformance spec, Case registered) {
        // The verb and the path come from the operation, so a case cannot call anything else
        String[] verbAndPath = registered.operation().split(" ", 2);
        Invocation.Builder request = registered.request().apply(target().path(verbAndPath[1]));
        byte[] body;
        LiveResponse live;
        try (Response response = registered.body() == null
                ? request.method(verbAndPath[0]) : request.method(verbAndPath[0], registered.body())) {
            body = response.readEntity(byte[].class);
            live = new LiveResponse(response.getStatus(), response.getHeaderString("Content-Type"), body);
        }

        List<String> problems = spec.check(registered.operation(), registered.status(), live);
        if (!problems.isEmpty()) {
            Assertions.fail("The response for the case \"" + registered.shape()
                    + "\" differs from openapi.json:\n" + String.join("\n", problems));
        }

        if (!registered.shows().isEmpty()) {
            JsonObject json = Json.createReader(new ByteArrayInputStream(body)).readObject();
            for (String pointer : registered.shows()) {
                Assertions.assertTrue(Json.createPointer(pointer).containsValue(json), () -> registered.operation()
                        + ": the case \"" + registered.shape() + "\" exists to check " + pointer
                        + ", which the response does not have: " + json);
            }
        }
    }

    private void postAsAdmin(String path, Form form) {
        assertOk(as(adminToken(), target().path(path)).post(Entity.form(form)));
    }

    private static Invocation.Builder as(String token, WebTarget api) {
        return api.request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token);
    }

    private static void assertOk(Response response) {
        Assertions.assertEquals(200, response.getStatus());
    }

    /**
     * One request to an operation.
     *
     * @param operation Verb and path as in the document, for example {@code GET /user/{username}}
     * @param shape     What distinguishes this response from the operation's others
     * @param status    Status the server must answer with
     * @param shows     JSON pointers to properties that must be in the response, or the case checks nothing
     * @param request   Does the setup, fills in path and query parameters, and authenticates
     * @param body      Request body, or null
     */
    private record Case(String operation, String shape, int status, List<String> shows,
                        Function<WebTarget, Invocation.Builder> request, Entity<?> body) {

        Case(String operation, String shape, Function<WebTarget, Invocation.Builder> request) {
            this(operation, shape, 200, List.of(), request, null);
        }

        Case showing(String... pointers) {
            return new Case(operation, shape, status, List.of(pointers), request, body);
        }

        Case sending(Form form) {
            return new Case(operation, shape, status, shows, request, Entity.form(form));
        }
    }
}
