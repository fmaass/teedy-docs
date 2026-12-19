package com.sismics.docs.rest;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;

/**
 * Feeds {@link OpenApiCoverage} a small document of its own, to prove that it reports every declared state
 * the responses did not show.
 */
public class TestOpenApiCoverage {
    private static final String LIST = "GET /list";

    private static final String COMPLETE = "{'items': ["
            + "{'id': '1', 'note': null, 'tag': {'name': 'a'}},"
            + "{'id': '2', 'note': 'b', 'tag': {'name': 'a', 'icon': 'c'}, 'next': {'id': '3', 'note': 'd'}}]}";

    private static final String SPEC = """
            {
              "paths": {
                "/list": {"get": {"responses": {
                  "200": {"content": {"application/json": {"schema": {"$ref": "#/components/schemas/List"}}}},
                  "404": {"description": "No body"}}}},
                "/other": {"get": {"responses": {
                  "200": {"content": {"application/json": {"schema": {"$ref": "#/components/schemas/List"}}}}}}},
                "/inline": {"get": {"responses": {"200": {"content": {"application/json": {"schema":
                  {"type": "array", "items": {"type": "object", "properties": {"a": {"type": "string"}}}}}}}}}},
                "/composed": {"get": {"responses": {"200": {"content": {"application/json": {"schema":
                  {"$ref": "#/components/schemas/Composed"}}}}}}},
                "/choice": {"get": {"responses": {"200": {"content": {"application/json": {"schema":
                  {"oneOf": [{"type": "string"}, {"$ref": "#/components/schemas/Tag"}]}}}}}}},
                "/scalars": {"get": {"responses": {"200": {"content": {"application/json": {"schema":
                  {"oneOf": [{"type": "string"}, {"type": "number"}]}}}}}}},
                "/nullable-choice": {"get": {"responses": {"200": {"content": {"application/json": {"schema":
                  {"oneOf": [{"type": "string", "nullable": true}, {"type": "number"}]}}}}}}},
                "/referenced-response": {"get": {"responses": {"200": {"$ref": "#/components/responses/Tags"}}}},
                "/chained": {"get": {"responses": {"200": {"content": {"application/json": {"schema":
                  {"$ref": "#/components/schemas/Alias"}}}}}}},
                "/elsewhere": {"get": {"responses": {"200": {"content": {"application/json": {"schema":
                  {"$ref": "#/definitions/Tag"}}}}}}}
              },
              "components": {"responses": {"Tags": {"content": {"application/json": {"schema":
                {"$ref": "#/components/schemas/Tag"}}}}}, "schemas": {
                "Alias": {"$ref": "#/components/schemas/Tag"},
                "List": {"type": "object", "required": ["items"], "properties": {
                  "items": {"type": "array", "items": {"$ref": "#/components/schemas/Item"}}}},
                "Item": {"type": "object", "required": ["id", "note"], "properties": {
                  "id": {"type": "string"},
                  "note": {"type": "string", "nullable": true},
                  "tag": {"$ref": "#/components/schemas/Tag"},
                  "next": {"$ref": "#/components/schemas/Item"}}},
                "Tag": {"type": "object", "required": ["name"], "properties": {
                  "name": {"type": "string"},
                  "icon": {"type": "string"}}},
                "Composed": {"allOf": [{"$ref": "#/components/schemas/Tag"}]}
              }}
            }
            """;

    @Test
    public void acceptsResponsesThatShowEveryState() throws IOException {
        Assertions.assertEquals(List.of(), gaps(Map.of(), COMPLETE));
    }

    @Test
    public void addsUpWhatSeveralResponsesShow() throws IOException {
        Assertions.assertEquals(List.of(), gaps(Map.of(),
                "{'items': [{'id': '1', 'note': null, 'next': {'id': '3', 'note': 'd'}}]}",
                "{'items': [{'id': '2', 'note': null, 'tag': {'name': 'a'}}]}",
                "{'items': [{'id': '2', 'note': null, 'tag': {'name': 'a', 'icon': 'c'}}]}"));
    }

    @Test
    public void reportsAnOptionalPropertyThatIsAlwaysThere() throws IOException {
        Assertions.assertEquals(List.of("Tag.icon absent: declared, but no response showed it"),
                gaps(Map.of(), COMPLETE.replace("{'name': 'a'}", "{'name': 'a', 'icon': 'c'}")));
    }

    @Test
    public void reportsAnOptionalPropertyThatIsNeverThere() throws IOException {
        Assertions.assertEquals(List.of("Tag.icon value: declared, but no response showed it"),
                gaps(Map.of(), COMPLETE.replace(", 'icon': 'c'", "")));
    }

    @Test
    public void reportsANullablePropertyThatIsNeverNull() throws IOException {
        Assertions.assertEquals(List.of("Item.note null: declared, but no response showed it"),
                gaps(Map.of(), COMPLETE.replace("null", "'x'")));
    }

    @Test
    public void reportsANullablePropertyThatIsAlwaysNull() throws IOException {
        Assertions.assertEquals(List.of("Item.note value: declared, but no response showed it"),
                gaps(Map.of(), COMPLETE.replace("'note': 'b'", "'note': null").replace("'note': 'd'", "'note': null")));
    }

    @Test
    public void reportsEverythingBelowAnArrayThatIsAlwaysEmpty() throws IOException {
        Assertions.assertEquals(List.of("Item.id value", "Item.next absent", "Item.next value", "Item.note null",
                        "Item.note value", "Item.tag absent", "Item.tag value", "Tag.icon absent", "Tag.icon value",
                        "Tag.name value").stream().map(state -> state + ": declared, but no response showed it").toList(),
                gaps(Map.of(), "{'items': []}"));
    }

    @Test
    public void acceptsAGapWithAReasonOnlyWhileItIsOne() throws IOException {
        String neverNull = COMPLETE.replace("null", "'x'");
        Assertions.assertEquals(List.of(), gaps(Map.of("Item.note null", "reason"), neverNull));
        Assertions.assertEquals(List.of("Item.note null: listed as unreachable, but a response showed it"),
                gaps(Map.of("Item.note null", "reason"), COMPLETE));
        Assertions.assertEquals(List.of("Item.id null: listed as unreachable, but the schema does not declare it"),
                gaps(Map.of("Item.id null", "reason"), COMPLETE));
    }

    @Test
    public void ignoresOtherOperationsAndBodilessResponses() throws IOException {
        OpenApiCoverage coverage = new OpenApiCoverage(SPEC, List.of(LIST));
        coverage.record("GET /other", 200, json(COMPLETE));
        coverage.record(LIST, 404, new byte[0]);
        Assertions.assertTrue(coverage.findGaps(Map.of())
                .contains("List.items value: declared, but no response showed it"));
    }

    @Test
    public void reportsASchemaItCannotFollow() throws IOException {
        Assertions.assertEquals(List.of("GET /inline[]: this check needs a name for the object, "
                + "move its schema to components.schemas"), gapsOf("GET /inline"));
        Assertions.assertEquals(List.of("GET /composed: this check cannot follow allOf"), gapsOf("GET /composed"));
        Assertions.assertEquals(List.of("GET /choice: this check can only judge oneOf of plain scalar types"),
                gapsOf("GET /choice"));
        Assertions.assertEquals(List.of(), gapsOf("GET /scalars"));
    }

    @Test
    public void refusesANullableAlternative() throws IOException {
        Assertions.assertEquals(List.of("GET /nullable-choice: this check cannot judge a nullable alternative of oneOf"),
                gapsOf("GET /nullable-choice"));
    }

    @Test
    public void refusesAReferencedResponse() throws IOException {
        Assertions.assertEquals(List.of("GET /referenced-response 200: this check cannot follow a referenced response, "
                + "describe it in the operation"), gapsOf("GET /referenced-response"));
    }

    @Test
    public void refusesAReferenceItDoesNotFollowToTheEnd() throws IOException {
        Assertions.assertEquals(List.of("GET /chained: this check cannot follow the reference "
                + "#/components/schemas/Alias, refer to a schema in components.schemas that is not a reference itself"),
                gapsOf("GET /chained"));
        Assertions.assertEquals(List.of("GET /elsewhere: this check cannot follow the reference "
                + "#/definitions/Tag, refer to a schema in components.schemas that is not a reference itself"),
                gapsOf("GET /elsewhere"));
        // Recording must not trip over it either, because the refusal only comes at the end
        OpenApiCoverage coverage = new OpenApiCoverage(SPEC, List.of("GET /elsewhere"));
        coverage.record("GET /elsewhere", 200, json("{'name': 'a'}"));
        Assertions.assertEquals(1, coverage.findGaps(Map.of()).size());
    }

    private static List<String> gapsOf(String operation) throws IOException {
        return new OpenApiCoverage(SPEC, List.of(operation)).findGaps(Map.of());
    }

    private static List<String> gaps(Map<String, String> unreachable, String... bodies) throws IOException {
        OpenApiCoverage coverage = new OpenApiCoverage(SPEC, List.of(LIST));
        for (String body : bodies) {
            coverage.record(LIST, 200, json(body));
        }
        return coverage.findGaps(unreachable);
    }

    private static byte[] json(String body) {
        return body.replace('\'', '"').getBytes(StandardCharsets.UTF_8);
    }
}
