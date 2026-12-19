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
import java.nio.file.Files;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/**
 * Sends one real request per registered case and compares the answer with the published OpenAPI document,
 * {@code public/apidoc/openapi.json}.
 *
 * <p>To cover an operation, describe its responses in the document, mark it with
 * {@code "x-conformance": true} and add a {@link Case} here. An optional property is only checked while
 * the server sends it, so each shape a response can take needs its own case. For the document operations
 * {@link OpenApiCoverage} proves that the cases show them all.</p>
 */
public class TestOpenApiConformance extends BaseJerseyTest {

    private static final String STEP_IS_OPEN = "a document only carries the open step, and the field is set when it ends";

    private List<Case> cases() {
        return Stream.of(appCases(), userCases(), documentCases()).flatMap(List::stream).toList();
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

    private List<Case> documentCases() {
        Form minimal = new Form().param("title", "Conformance").param("language", "eng");
        return List.of(
                new Case("GET /document/list", "without files", api -> as(documents().ownerToken, api))
                        .showing("/documents/0"),
                new Case("GET /document/list", "with files", api ->
                        as(documents().ownerToken, api.queryParam("files", true))).showing("/documents/0/files"),
                new Case("GET /document/list", "search result", api ->
                        as(documents().ownerToken, api.queryParam("search", ConformanceDocuments.SEARCH)))
                        .showing("/documents/0", "/suggestions/0"),
                new Case("POST /document/list", "without files", api -> as(documents().ownerToken, api))
                        .sending(new Form()).showing("/documents/0"),
                new Case("POST /document/list", "with files", api -> as(documents().ownerToken, api))
                        .sending(new Form().param("files", "true")).showing("/documents/0/files"),

                new Case("GET /document/{id}", "everything, owner, without files", api ->
                        as(documents().ownerToken, api.resolveTemplate("id", documents().fullId)))
                        .showing("/relations/0", "/inherited_acls/0", "/contributors/0"),
                new Case("GET /document/{id}", "everything, owner, with files", api ->
                        as(documents().ownerToken, api.resolveTemplate("id", documents().fullId)
                                .queryParam("files", true))).showing("/files/0", "/files/1"),
                new Case("GET /document/{id}", "everything, reader, without files", api ->
                        as(documents().readerToken, api.resolveTemplate("id", documents().fullId))),
                new Case("GET /document/{id}", "everything, reader, with files", api ->
                        as(documents().readerToken, api.resolveTemplate("id", documents().fullId)
                                .queryParam("files", true))).showing("/files/0"),
                new Case("GET /document/{id}", "everything, anonymous by share link", api ->
                        api.resolveTemplate("id", documents().fullId)
                                .queryParam("share", documents().shareId).request()),
                new Case("GET /document/{id}", "nothing, owner, without files", api ->
                        as(documents().ownerToken, api.resolveTemplate("id", documents().bareId))),
                new Case("GET /document/{id}", "nothing, owner, with files", api ->
                        as(documents().ownerToken, api.resolveTemplate("id", documents().bareId)
                                .queryParam("files", true))).showing("/files"),
                new Case("GET /document/{id}", "not readable", api ->
                        as(documents().readerToken, api.resolveTemplate("id", documents().bareId))).answering(404),

                new Case("PUT /document", "created", api -> as(documents().ownerToken, api)).sending(minimal),
                new Case("POST /document/{id}", "updated", api -> as(documents().ownerToken,
                        api.resolveTemplate("id", documents().createDocument(minimal)))).sending(minimal),
                new Case("DELETE /document/{id}", "moved to the trash", api -> as(documents().ownerToken,
                        api.resolveTemplate("id", documents().createDocument(minimal)))),
                new Case("GET /document/trash", "with and without description", api -> {
                    documents().createTrashedDocument(minimal);
                    documents().createTrashedDocument(new Form().param("title", "Described")
                            .param("language", "eng").param("description", "A description"));
                    return as(documents().ownerToken, api);
                }).showing("/documents/1"),
                new Case("POST /document/{id}/restore", "restored", api -> as(documents().ownerToken,
                        api.resolveTemplate("id", documents().createTrashedDocument(minimal)))).sending(new Form()));
    }

    /** What the document schemas declare although no document operation can send it. */
    private static final Map<String, String> UNREACHABLE_DOCUMENT_STATES = Map.ofEntries(
            Map.entry("DocumentRelation.create_date null",
                    "only a row written by an old version can have no creation date"),
            Map.entry("DocumentRouteStep.comment value", STEP_IS_OPEN),
            Map.entry("DocumentRouteStep.end_date value", STEP_IS_OPEN),
            Map.entry("DocumentRouteStep.validator_username value", STEP_IS_OPEN),
            Map.entry("DocumentRouteStep.transition value", STEP_IS_OPEN),
            Map.entry("RouteStepTarget.name null", "a step is assigned to a user or a group, and both have a name"),
            Map.entry("InheritedAcl.name null", "only a share link can lack a name, and a tag cannot have one"),
            Map.entry("File.creator null", "a foreign key keeps the user of every file in the database"),
            Map.entry("File.document_id null", "these operations only send the files of a document"));

    private ConformanceDocuments documents;

    /** Created once for all cases, by the first one that needs it. */
    private ConformanceDocuments documents() throws Exception {
        if (documents == null) {
            documents = new ConformanceDocuments(target(), clientUtil, adminToken());
        }
        return documents;
    }

    @TestFactory
    public Stream<DynamicTest> liveResponsesConform() throws IOException {
        OpenApiConformance spec = OpenApiConformance.ofPublishedSpec();
        OpenApiCoverage documentCoverage = new OpenApiCoverage(Files.readString(OpenApiConformance.SPEC),
                documentCases().stream().map(Case::operation).toList());
        Stream<DynamicTest> live = cases().stream().map(registered -> DynamicTest.dynamicTest(
                registered.operation() + ", " + registered.shape(), () -> {
                    LiveResponse response = verify(spec, registered);
                    documentCoverage.record(registered.operation(), response.status(), response.body());
                }));
        // Runs last, because it judges what all the cases before it have shown
        return Stream.concat(live, Stream.of(DynamicTest.dynamicTest("document cases show every declared state", () ->
                Assertions.assertEquals(List.of(), documentCoverage.findGaps(UNREACHABLE_DOCUMENT_STATES)))));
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

    private LiveResponse verify(OpenApiConformance spec, Case registered) throws Exception {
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
        return live;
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

    @FunctionalInterface
    private interface RequestSetup {
        Invocation.Builder apply(WebTarget api) throws Exception;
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
                        RequestSetup request, Entity<?> body) {

        Case(String operation, String shape, RequestSetup request) {
            this(operation, shape, 200, List.of(), request, null);
        }

        Case showing(String... pointers) {
            return new Case(operation, shape, status, List.of(pointers), request, body);
        }

        Case answering(int expectedStatus) {
            return new Case(operation, shape, expectedStatus, shows, request, body);
        }

        Case sending(Form form) {
            return new Case(operation, shape, status, shows, request, Entity.form(form));
        }
    }
}
