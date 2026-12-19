package com.sismics.docs.rest;

import com.fasterxml.jackson.core.JsonPointer;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.MissingNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.TextNode;
import com.networknt.schema.Schema;
import com.networknt.schema.SchemaRegistry;
import com.networknt.schema.SchemaRegistryConfig;
import com.networknt.schema.dialect.Dialects;
import com.networknt.schema.path.PathType;
import jakarta.ws.rs.core.MediaType;

import java.io.IOException;
import java.net.URLDecoder;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.TreeSet;

/**
 * Compares a response with what an OpenAPI 3.0 document says about it. Every method returns the list
 * of problems it found, each naming the operation, so an empty list means conformance.
 *
 * <p>The published schemas are open: a client must tolerate a property a later server adds. The server
 * itself gets no such leeway here, so a property the schema does not declare is a problem too. The
 * validator library cannot report that for an open schema, hence {@link #findUndeclared}.</p>
 *
 * <p>An operation is written as in the document, for example {@code GET /user/{username}}.</p>
 */
final class OpenApiConformance {
    /** The extension by which an operation opts in. */
    static final String MARKER = "x-conformance";

    private static final Path SPEC = Path.of("src/main/webapp/public/apidoc/openapi.json");

    private static final Set<String> VERBS =
            Set.of("get", "put", "post", "delete", "options", "head", "patch", "trace");

    private static final int MAX_REFERENCE_HOPS = 20;

    private static final ObjectMapper JSON =
            new ObjectMapper().enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);

    private static final SchemaRegistry SCHEMAS = SchemaRegistry.withDefaultDialect(Dialects.getOpenApi30(),
            builder -> builder.schemaRegistryConfig(SchemaRegistryConfig.builder()
                    .pathType(PathType.JSON_PATH)
                    .formatAssertionsEnabled(true)
                    .build()));

    private final JsonNode spec;

    OpenApiConformance(String spec) throws IOException {
        this.spec = JSON.readTree(spec);
    }

    static OpenApiConformance ofPublishedSpec() throws IOException {
        return new OpenApiConformance(Files.readString(SPEC));
    }

    /** What the server sent. */
    record LiveResponse(int status, String contentType, byte[] body) {
    }

    /** Every {@code $ref} of the document, anywhere in it, that leads nowhere. */
    List<String> findBrokenReferences() {
        List<String> problems = new ArrayList<>();
        collectBrokenReferences(spec, "", problems);
        return problems;
    }

    /** Marked operations without a case, and cases whose operation is not marked. */
    List<String> findRegistrationProblems(Collection<String> operationsWithCase) {
        Set<String> marked = new TreeSet<>();
        spec.path("paths").properties().forEach(path -> path.getValue().properties().forEach(operation -> {
            if (VERBS.contains(operation.getKey()) && operation.getValue().path(MARKER).asBoolean()) {
                marked.add(operation.getKey().toUpperCase(Locale.ROOT) + " " + path.getKey());
            }
        }));

        List<String> problems = new ArrayList<>();
        for (String operation : marked) {
            if (!operationsWithCase.contains(operation)) {
                problems.add(operation + ": marked with " + MARKER + " but has no case");
            }
        }
        for (String operation : new TreeSet<>(operationsWithCase)) {
            if (!marked.contains(operation)) {
                problems.add(operation + ": has a case but is not marked with " + MARKER);
            }
        }
        return problems;
    }

    /** Everything in which a response departs from the document. */
    List<String> check(String operation, int expectedStatus, LiveResponse response) {
        List<String> problems = new ArrayList<>();
        collectProblems(operation, expectedStatus, response, problems);
        return problems.stream().map(problem -> operation + " " + response.status() + ": " + problem).toList();
    }

    private void collectProblems(String operation, int expectedStatus, LiveResponse response, List<String> problems) {
        String[] verbAndPath = operation.split(" ", 2);
        JsonNode described = spec.path("paths").path(verbAndPath[1]).path(verbAndPath[0].toLowerCase(Locale.ROOT));
        if (described.isMissingNode()) {
            problems.add("the operation is not in the spec");
            return;
        }
        String text = new String(response.body(), StandardCharsets.UTF_8);
        if (response.status() != expectedStatus) {
            problems.add("expected status " + expectedStatus + ", the body is " + text);
            return;
        }
        JsonNode documented = resolve(described.path("responses").path(String.valueOf(response.status())));
        if (documented.isMissingNode()) {
            problems.add("the spec does not describe this status");
            return;
        }
        JsonNode content = documented.path("content");
        if (content.isEmpty()) {
            if (response.body().length > 0) {
                problems.add("the spec describes no body, the server sent " + text);
            }
            return;
        }
        List<String> describedTypes = content.properties().stream().map(entry -> entry.getKey()).toList();
        if (response.contentType() == null || response.contentType().isBlank()) {
            problems.add("the response has no content type, the spec describes " + describedTypes);
            return;
        }
        MediaType sent = MediaType.valueOf(response.contentType());
        String contentType = (sent.getType() + "/" + sent.getSubtype()).toLowerCase(Locale.ROOT);
        JsonNode media = findMedia(content, contentType);
        if (media == null) {
            problems.add("the content type is '" + contentType + "', the spec describes " + describedTypes);
            return;
        }
        JsonNode schema = media.path("schema");
        if (schema.isEmpty()) {
            problems.add("the spec has no schema for " + contentType);
            return;
        }
        if ("binary".equals(resolve(schema).path("format").asText())) {
            return;
        }

        String charset = sent.getParameters().getOrDefault(MediaType.CHARSET_PARAMETER, "UTF-8");
        if (!"UTF-8".equalsIgnoreCase(charset)) {
            problems.add("the charset is " + charset + ", this check reads only UTF-8");
            return;
        }
        try {
            // Unlike the constructor of String, a new decoder refuses malformed input
            text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(response.body())).toString();
        } catch (CharacterCodingException e) {
            problems.add("the body is not valid UTF-8");
            return;
        }

        JsonNode body;
        if (contentType.startsWith("text/")) {
            body = TextNode.valueOf(text);
        } else {
            try {
                body = JSON.readTree(text);
            } catch (JsonProcessingException e) {
                body = MissingNode.getInstance();
            }
            if (body.isMissingNode()) {
                problems.add("$: the body is not valid JSON: '" + text + "'");
                return;
            }
        }
        List<String> broken = findBrokenReferences();
        if (!broken.isEmpty()) {
            problems.addAll(broken);
            return;
        }
        validatorOf(schema).validate(body).forEach(error ->
                problems.add(error.getInstanceLocation() + ": " + error.getMessage()));
        findUndeclared(body, List.of(schema), "$", problems);
    }

    private static JsonNode findMedia(JsonNode content, String contentType) {
        for (String key : List.of(contentType, contentType.replaceFirst("/.*", "/*"), "*/*")) {
            if (content.has(key)) {
                return content.get(key);
            }
        }
        return null;
    }

    /** The schema sits at the root of a copy of the whole document, so its references keep their meaning. */
    private Schema validatorOf(JsonNode schema) {
        ObjectNode root = spec.deepCopy();
        root.putArray("allOf").add(schema);
        return SCHEMAS.getSchema(root);
    }

    /**
     * Reports the properties of a value, at any depth, that none of its schemas declares.
     *
     * <p>{@code additionalProperties} counts as a declaration only with a schema, the way a map is
     * described. {@code additionalProperties: true} is the default and declares nothing.</p>
     */
    private void findUndeclared(JsonNode value, List<JsonNode> schemas, String path, List<String> problems) {
        if (!value.isContainerNode()) {
            return;
        }
        List<JsonNode> parts = new ArrayList<>();
        schemas.forEach(schema -> collectParts(schema, parts));
        for (JsonNode part : parts) {
            if (part.has("oneOf") || part.has("anyOf")) {
                problems.add(path + ": this check cannot tell which properties oneOf or anyOf declares");
                return;
            }
        }
        if (value.isArray()) {
            List<JsonNode> items = declaredBy(parts, "items");
            if (items.isEmpty() && !value.isEmpty()) {
                problems.add(path + ": the schema does not describe the items of this array");
                return;
            }
            for (int i = 0; i < value.size(); i++) {
                findUndeclared(value.get(i), items, path + "[" + i + "]", problems);
            }
            return;
        }
        value.properties().forEach(property -> {
            String propertyPath = path + "." + property.getKey();
            List<JsonNode> declared = declaredBy(declaredBy(parts, "properties"), property.getKey());
            if (declared.isEmpty()) {
                declared = declaredBy(parts, "additionalProperties");
            }
            if (declared.isEmpty()) {
                problems.add(propertyPath + ": the property is not declared in the schema");
            } else {
                findUndeclared(property.getValue(), declared, propertyPath, problems);
            }
        });
    }

    private static List<JsonNode> declaredBy(List<JsonNode> parts, String key) {
        return parts.stream().map(part -> part.path(key)).filter(JsonNode::isObject).toList();
    }

    /** A schema and everything it includes by {@code allOf}, with references followed. */
    private void collectParts(JsonNode schema, List<JsonNode> parts) {
        JsonNode resolved = resolve(schema);
        if (parts.stream().anyMatch(part -> part == resolved)) {
            return;
        }
        parts.add(resolved);
        resolved.path("allOf").forEach(part -> collectParts(part, parts));
    }

    /** Follows references to the node they mean, which is a missing node when they lead nowhere. */
    private JsonNode resolve(JsonNode node) {
        JsonNode resolved = node;
        for (int hops = 0; resolved.has("$ref"); hops++) {
            String reference = resolved.get("$ref").asText();
            if (!reference.startsWith("#/") || hops == MAX_REFERENCE_HOPS) {
                return MissingNode.getInstance();
            }
            resolved = spec.at(JsonPointer.compile(
                    URLDecoder.decode(reference.substring(1).replace("+", "%2B"), StandardCharsets.UTF_8)));
        }
        return resolved;
    }

    private void collectBrokenReferences(JsonNode node, String pointer, List<String> problems) {
        if (node.has("$ref") && resolve(node).isMissingNode()) {
            problems.add(pointer + ": the reference " + node.get("$ref") + " leads nowhere");
        }
        node.properties().forEach(entry -> collectBrokenReferences(entry.getValue(),
                pointer + "/" + entry.getKey().replace("~", "~0").replace("/", "~1"), problems));
        if (node.isArray()) {
            for (int i = 0; i < node.size(); i++) {
                collectBrokenReferences(node.get(i), pointer + "/" + i, problems);
            }
        }
    }
}
