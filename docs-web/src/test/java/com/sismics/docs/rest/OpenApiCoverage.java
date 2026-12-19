package com.sismics.docs.rest;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.MissingNode;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * Tells which states of the declared properties a group of operations never showed. {@link OpenApiConformance}
 * accepts a schema that calls everything optional or nullable, because no response departs from it. Here each
 * such claim needs evidence: an optional property must be seen absent, a nullable one must be seen null, and
 * every property must be seen with a value.
 *
 * <p>A state is written {@code Schema.property absent}, {@code Schema.property null} or
 * {@code Schema.property value}. It counts as seen when any recorded response showed it, whichever operation
 * sent it. Only object schemas under {@code components.schemas} are followed, through properties and arrays.
 * A schema this class cannot follow is reported rather than skipped.</p>
 */
final class OpenApiCoverage {
    private static final String COMPONENTS = "#/components/schemas/";

    private static final ObjectMapper JSON = new ObjectMapper();

    private final JsonNode spec;

    private final Set<String> operations;

    private final Set<String> seen = new TreeSet<>();

    /**
     * @param operations The group, each operation as in the document, for example {@code GET /user/{username}}
     */
    OpenApiCoverage(String spec, Collection<String> operations) throws IOException {
        this.spec = JSON.readTree(spec);
        this.operations = new TreeSet<>(operations);
    }

    /** Notes what a response shows. A response of an operation outside the group is ignored. */
    void record(String operation, int status, byte[] body) throws IOException {
        if (!operations.contains(operation) || body.length == 0) {
            return;
        }
        for (StatusSchema described : jsonSchemasOf(operation)) {
            if (described.status().equals(String.valueOf(status))) {
                recordValue(JSON.readTree(body), described.schema());
            }
        }
    }

    /**
     * @param unreachable States that no operation of the group can produce, each with the reason. An entry
     *                    that is not needed is a problem too, so the list cannot outlive its reasons.
     */
    List<String> findGaps(Map<String, String> unreachable) {
        List<String> problems = new ArrayList<>();
        Set<String> declared = new TreeSet<>();
        Set<String> visited = new TreeSet<>();
        for (String operation : operations) {
            responsesOf(operation).properties().forEach(response -> {
                if (response.getValue().has("$ref")) {
                    problems.add(operation + " " + response.getKey()
                            + ": this check cannot follow a referenced response, describe it in the operation");
                }
            });
            for (StatusSchema described : jsonSchemasOf(operation)) {
                collectStates(described.schema(), operation, declared, visited, problems);
            }
        }
        for (String state : declared) {
            if (!seen.contains(state) && !unreachable.containsKey(state)) {
                problems.add(state + ": declared, but no response showed it");
            }
        }
        for (String state : new TreeMap<>(unreachable).keySet()) {
            if (!declared.contains(state)) {
                problems.add(state + ": listed as unreachable, but the schema does not declare it");
            } else if (seen.contains(state)) {
                problems.add(state + ": listed as unreachable, but a response showed it");
            }
        }
        return problems;
    }

    private record StatusSchema(String status, JsonNode schema) {
    }

    private JsonNode responsesOf(String operation) {
        String[] verbAndPath = operation.split(" ", 2);
        return spec.path("paths").path(verbAndPath[1]).path(verbAndPath[0].toLowerCase(Locale.ROOT)).path("responses");
    }

    private List<StatusSchema> jsonSchemasOf(String operation) {
        List<StatusSchema> schemas = new ArrayList<>();
        responsesOf(operation).properties().forEach(response -> {
            JsonNode schema = response.getValue().path("content").path("application/json").path("schema");
            if (!schema.isMissingNode()) {
                schemas.add(new StatusSchema(response.getKey(), schema));
            }
        });
        return schemas;
    }

    private void collectStates(JsonNode schema, String path, Set<String> declared, Set<String> visited,
                               List<String> problems) {
        JsonNode resolved = resolve(schema);
        if (resolved.isMissingNode() || resolved.has("$ref")) {
            problems.add(path + ": this check cannot follow the reference " + schema.path("$ref").asText()
                    + ", refer to a schema in components.schemas that is not a reference itself");
            return;
        }
        for (String keyword : List.of("allOf", "additionalProperties", "not")) {
            if (resolved.has(keyword)) {
                problems.add(path + ": this check cannot follow " + keyword);
            }
        }
        for (String keyword : List.of("oneOf", "anyOf")) {
            for (JsonNode choice : resolved.path(keyword)) {
                JsonNode option = resolve(choice);
                if (!option.has("type") || option.has("properties") || option.has("items")) {
                    problems.add(path + ": this check can only judge " + keyword + " of plain scalar types");
                } else if (option.path("nullable").asBoolean()) {
                    problems.add(path + ": this check cannot judge a nullable alternative of " + keyword);
                }
            }
        }
        if (resolved.has("items")) {
            collectStates(resolved.get("items"), path + "[]", declared, visited, problems);
        }
        if (!resolved.has("properties")) {
            return;
        }
        if (!schema.has("$ref")) {
            problems.add(path + ": this check needs a name for the object, move its schema to components.schemas");
            return;
        }
        String name = nameOf(schema);
        if (!visited.add(name)) {
            return;
        }
        Set<String> required = new TreeSet<>();
        resolved.path("required").forEach(property -> required.add(property.asText()));
        resolved.get("properties").properties().forEach(property -> {
            String propertyPath = name + "." + property.getKey();
            declared.add(propertyPath + " value");
            if (!required.contains(property.getKey())) {
                declared.add(propertyPath + " absent");
            }
            if (resolve(property.getValue()).path("nullable").asBoolean()) {
                declared.add(propertyPath + " null");
            }
            collectStates(property.getValue(), propertyPath, declared, visited, problems);
        });
    }

    private void recordValue(JsonNode value, JsonNode schema) {
        JsonNode resolved = resolve(schema);
        if (value.isArray()) {
            value.forEach(item -> recordValue(item, resolved.path("items")));
        } else if (value.isObject() && schema.has("$ref")) {
            resolved.path("properties").properties().forEach(property -> {
                JsonNode sent = value.path(property.getKey());
                seen.add(nameOf(schema) + "." + property.getKey()
                        + (sent.isMissingNode() ? " absent" : sent.isNull() ? " null" : " value"));
                recordValue(sent, property.getValue());
            });
        }
    }

    private static String nameOf(JsonNode reference) {
        return reference.get("$ref").asText().substring(COMPONENTS.length());
    }

    /** Follows one reference, to a missing node if it does not lead to {@code components.schemas}. */
    private JsonNode resolve(JsonNode schema) {
        if (!schema.has("$ref")) {
            return schema;
        }
        return schema.get("$ref").asText().startsWith(COMPONENTS)
                ? spec.path("components").path("schemas").path(nameOf(schema)) : MissingNode.getInstance();
    }
}
