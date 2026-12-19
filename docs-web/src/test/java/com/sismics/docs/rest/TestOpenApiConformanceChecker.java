package com.sismics.docs.rest;

import com.sismics.docs.rest.OpenApiConformance.LiveResponse;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * Proves that {@link OpenApiConformance} still notices planted violations. {@link TestOpenApiConformance}
 * is only worth its green if this is green.
 */
public class TestOpenApiConformanceChecker {
    private static final String SPEC = """
            {
              "openapi": "3.0.3",
              "info": {"title": "Planted", "version": "1", "description": "a \\"$ref\\": \\"#/nowhere\\" in prose"},
              "paths": {
                "/item/{id}": {
                  "parameters": [{"name": "id", "in": "path", "required": true, "schema": {"type": "string"}}],
                  "get": {
                    "x-conformance": true,
                    "responses": {
                      "200": {"description": "Success", "content": {
                        "application/json": {"schema": {"$ref": "#/components/schemas/Item"}}}},
                      "404": {"$ref": "#/components/responses/Failure"}
                    }
                  },
                  "delete": {"x-conformance": false, "responses": {"200": {"description": "Success"}}}
                },
                "/bare": {"post": {"x-conformance": true, "responses": {
                  "200": {"description": "Success", "content": {
                    "application/json": {"schema": {"type": "object"}}}}}}},
                "/nothing": {"post": {"responses": {"200": {"description": "Success"}}}},
                "/image": {"get": {"responses": {"200": {"description": "Success", "content": {
                  "image/*": {"schema": {"type": "string", "format": "binary"}}}}}}},
                "/any": {"get": {"responses": {"200": {"description": "Success", "content": {
                  "*/*": {"schema": {"type": "string", "format": "binary"}}}}}}},
                "/log": {"get": {"responses": {"200": {"description": "Success", "content": {
                  "text/plain": {"schema": {"type": "string", "maxLength": 5}}}}}}},
                "/untyped": {"get": {"responses": {"200": {"description": "Success", "content": {
                  "application/json": {}}}}}},
                "/choice": {"get": {"responses": {"200": {"description": "Success", "content": {
                  "application/json": {"schema": {"oneOf": [
                    {"type": "object", "properties": {"a": {"type": "string"}}},
                    {"type": "string"}]}}}}}}}
              },
              "components": {
                "responses": {
                  "Failure": {"description": "Failure", "content": {"application/json": {"schema": {
                    "type": "object", "required": ["type"], "properties": {"type": {"type": "string"}}}}}}
                },
                "schemas": {
                  "Named": {"type": "object", "required": ["name"], "properties": {"name": {"type": "string"}}},
                  "Item": {
                    "allOf": [{"$ref": "#/components/schemas/Named"}],
                    "type": "object",
                    "required": ["size"],
                    "properties": {
                      "size": {"type": "integer"},
                      "created": {"type": "string", "format": "date-time"},
                      "note": {"type": "string", "nullable": true},
                      "owner": {"$ref": "#/components/schemas/Named"},
                      "parts": {"type": "array", "items": {"$ref": "#/components/schemas/Item"}},
                      "counts": {"type": "object", "additionalProperties": {"type": "integer"}},
                      "loose": {"type": "array"}
                    }
                  }
                }
              }
            }
            """;

    private static final String ITEM = "GET /item/{id}";

    @ParameterizedTest
    @ValueSource(strings = {
            "{'name': 'a', 'size': 1}",
            "{'name': 'a', 'size': 1, 'note': null, 'owner': {'name': 'b'}, 'counts': {'x': 1}, 'parts': []}",
            "{'name': 'a', 'size': 1, 'parts': [{'name': 'b', 'size': 2, 'parts': [{'name': 'c', 'size': 3}]}]}"
    })
    public void acceptsAnObjectAsDeclared(String body) throws IOException {
        Assertions.assertEquals(List.of(), checkJson(ITEM, body));
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', quoteCharacter = '`', value = {
            // what is planted | body | JSON path | part of the problem
            "undeclared property       | {'name': 'a', 'size': 1, 'extra': 1} | $.extra | not declared",
            "undeclared null property  | {'name': 'a', 'size': 1, 'extra': null} | $.extra | not declared",
            "undeclared in an object   | {'name': 'a', 'size': 1, 'owner': {'name': 'b', 'extra': 1}} | $.owner.extra | not declared",
            "undeclared in an array    | {'name': 'a', 'size': 1, 'parts': [{'name': 'b', 'size': 1}, {'name': 'b', 'size': 1, 'extra': 1}]} | $.parts[1].extra | not declared",
            "undeclared in a map value | {'name': 'a', 'size': 1, 'counts': {'x': {'extra': 1}}} | $.counts.x.extra | not declared",
            "array without item schema | {'name': 'a', 'size': 1, 'loose': [1]} | $.loose | items",
            "missing property          | {'name': 'a'} | $ | 'size'",
            "missing inherited         | {'size': 1} | $ | 'name'",
            "missing nested            | {'name': 'a', 'size': 1, 'owner': {}} | $.owner | 'name'",
            "wrong type                | {'name': 'a', 'size': '1'} | $.size | string found",
            "wrong type in an array    | {'name': 'a', 'size': 1, 'parts': [1]} | $.parts[0] | integer found",
            "wrong format              | {'name': 'a', 'size': 1, 'created': 'today'} | $.created | date-time",
            "null where not nullable   | {'name': null, 'size': 1} | $.name | null found",
            "null object               | {'name': 'a', 'size': 1, 'owner': null} | $.owner | null found",
            "array instead of object   | [] | $ | array found",
            "not JSON                  | {'name' | $ | not valid JSON",
            "no body                   | `` | $ | not valid JSON"
    })
    public void rejectsAPlantedViolation(String planted, String body, String path, String message) throws IOException {
        List<String> problems = checkJson(ITEM, body);
        Assertions.assertTrue(problems.stream().anyMatch(problem ->
                        problem.startsWith(ITEM + " 200: " + path + ": ") && problem.contains(message)),
                planted + " was reported as " + problems);
    }

    @Test
    public void acceptsTheEmptyObjectOnlyWhenItIsEmpty() throws IOException {
        Assertions.assertEquals(List.of(), checkJson("POST /bare", "{}"));
        assertOnlyProblem(checkJson("POST /bare", "{'status': 'ok'}"), "POST /bare 200: $.status: ", "not declared");
        Assertions.assertFalse(checkJson("POST /bare", "").isEmpty());
    }

    @Test
    public void acceptsAnEmptyBodyOnlyWhenItIsEmpty() throws IOException {
        Assertions.assertEquals(List.of(), check("POST /nothing", null, ""));
        assertOnlyProblem(check("POST /nothing", "application/json", "{}"), "POST /nothing 200: ", "no body");
    }

    @Test
    public void checksABinaryBodyByContentTypeOnly() throws IOException {
        Assertions.assertEquals(List.of(), check("GET /image", "image/png", "\u0000{"));
        assertOnlyProblem(check("GET /image", "application/json", "{}"), "GET /image 200: ", "application/json");
        assertOnlyProblem(check("GET /image", null, "x"), "GET /image 200: ", "image/*");
    }

    @Test
    public void requiresAContentTypeEvenWhenAnyIsAllowed() throws IOException {
        Assertions.assertEquals(List.of(), check("GET /any", "image/png", "x"));
        assertOnlyProblem(check("GET /any", null, "x"), "GET /any 200: ", "no content type");
        assertOnlyProblem(check("GET /any", " ", "x"), "GET /any 200: ", "no content type");
    }

    @Test
    public void readsTextAndJsonAsUtf8Only() throws IOException {
        Assertions.assertEquals(List.of(), check("GET /log", "text/plain", "\u00e9\u00e9\u00e9"));
        // Six characters in the declared charset, which is more than the schema allows, but three in UTF-8
        assertOnlyProblem(check("GET /log", "text/plain;charset=ISO-8859-1", "\u00e9\u00e9\u00e9"),
                "GET /log 200: ", "ISO-8859-1");
        assertOnlyProblem(new OpenApiConformance(SPEC).check("GET /log", 200,
                new LiveResponse(200, "text/plain", new byte[] {(byte) 0xe9})), "GET /log 200: ", "not valid UTF-8");
    }

    @Test
    public void checksATextBody() throws IOException {
        Assertions.assertEquals(List.of(), check("GET /log", "text/plain;charset=UTF-8", "{\"a\""));
        assertOnlyProblem(check("GET /log", "text/html", "a"), "GET /log 200: ", "text/html");
        assertOnlyProblem(check("GET /log", "text/plain", "longer"), "GET /log 200: $: ", "5");
    }

    @Test
    public void checksTheStatus() throws IOException {
        OpenApiConformance planted = new OpenApiConformance(SPEC);
        LiveResponse notFound = json(404, "{'type': 'NotFound'}");
        Assertions.assertEquals(List.of(), planted.check(ITEM, 404, notFound));
        assertOnlyProblem(planted.check(ITEM, 404, json(404, "{'type': 1}")), ITEM + " 404: $.type: ", "integer found");
        assertOnlyProblem(planted.check(ITEM, 200, notFound), ITEM + " 404: ", "expected status 200");
        assertOnlyProblem(planted.check(ITEM, 500, json(500, "{}")), ITEM + " 500: ", "not describe this status");
    }

    @Test
    public void refusesWhatItCannotJudge() throws IOException {
        assertOnlyProblem(checkJson("GET /untyped", "{}"), "GET /untyped 200: ", "no schema");
        assertOnlyProblem(checkJson("GET /choice", "{'a': 'b'}"), "GET /choice 200: $: ", "oneOf");
        assertOnlyProblem(checkJson("GET /absent", "{}"), "GET /absent", "not in the spec");
    }

    @Test
    public void findsAnUnresolvedReference() throws IOException {
        Assertions.assertEquals(List.of(), new OpenApiConformance(SPEC).findBrokenReferences());

        String broken = SPEC.replace("\"items\": {\"$ref\": \"#/components/schemas/Item\"}",
                "\"items\": {\"$ref\": \"#/components/schemas/Gone\"}");
        assertOnlyProblem(new OpenApiConformance(broken).findBrokenReferences(),
                "/components/schemas/Item/properties/parts/items: ", "#/components/schemas/Gone");
        // The response that needs the broken schema fails too, it does not pass unchecked
        Assertions.assertFalse(new OpenApiConformance(broken)
                .check(ITEM, 200, json(200, "{'name': 'a', 'size': 1}")).isEmpty());

        String external = SPEC.replace("#/components/responses/Failure", "other.json#/Failure");
        assertOnlyProblem(new OpenApiConformance(external).findBrokenReferences(), "/paths/", "other.json#/Failure");

        String circular = SPEC.replace("{\"type\": \"object\", \"required\": [\"name\"], \"properties\": {\"name\": {\"type\": \"string\"}}}",
                "{\"$ref\": \"#/components/schemas/Named\"}");
        Assertions.assertFalse(new OpenApiConformance(circular).findBrokenReferences().isEmpty());
    }

    @Test
    public void findsAMarkWithoutCaseAndACaseWithoutMark() throws IOException {
        OpenApiConformance planted = new OpenApiConformance(SPEC);
        Assertions.assertEquals(List.of(), planted.findRegistrationProblems(List.of(ITEM, "POST /bare", ITEM)));
        assertOnlyProblem(planted.findRegistrationProblems(List.of(ITEM)), "POST /bare: ", "no case");
        assertOnlyProblem(planted.findRegistrationProblems(List.of(ITEM, "POST /bare", "POST /nothing")),
                "POST /nothing: ", "not marked");
        assertOnlyProblem(planted.findRegistrationProblems(List.of(ITEM, "POST /bare", "DELETE /item/{id}")),
                "DELETE /item/{id}: ", "not marked");
        assertOnlyProblem(planted.findRegistrationProblems(List.of(ITEM, "POST /bare", "GET /absent")),
                "GET /absent: ", "not marked");
    }

    private static void assertOnlyProblem(List<String> problems, String start, String part) {
        Assertions.assertEquals(1, problems.size(), problems::toString);
        Assertions.assertTrue(problems.get(0).startsWith(start) && problems.get(0).contains(part), problems::toString);
    }

    private static List<String> checkJson(String operation, String body) throws IOException {
        return new OpenApiConformance(SPEC).check(operation, 200, json(200, body));
    }

    private static List<String> check(String operation, String contentType, String body) throws IOException {
        return new OpenApiConformance(SPEC).check(operation, 200,
                new LiveResponse(200, contentType, body.getBytes(StandardCharsets.UTF_8)));
    }

    private static LiveResponse json(int status, String body) {
        return new LiveResponse(status, "application/json", body.replace('\'', '"').getBytes(StandardCharsets.UTF_8));
    }
}
