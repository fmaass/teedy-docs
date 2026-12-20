package com.sismics.docs.rest;

import com.sismics.util.filter.TokenBasedSecurityFilter;
import jakarta.json.JsonNumber;
import jakarta.json.JsonObject;
import jakarta.json.JsonValue;
import jakarta.ws.rs.ProcessingException;
import jakarta.ws.rs.client.Entity;
import jakarta.ws.rs.client.WebTarget;
import jakarta.ws.rs.core.Form;
import jakarta.ws.rs.core.Response;
import org.glassfish.jersey.client.ClientProperties;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.function.Executable;

import java.net.SocketTimeoutException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;

/**
 * Fixtures for the facet tests: a tag tree with documents, a facet request, and the same selection
 * asked of the document list.
 *
 * <p>Every expected number is written out by hand in the tests. {@link #assertSelection} first checks
 * it against the document list, so a wrong fixture fails with its own message and is never mistaken
 * for a wrong facet answer. The list takes names and the facets take IDs, so the list is asked only
 * about tags the caller can read; {@link #assertFacets} is for everything else.</p>
 */
abstract class TestAcceptFacetSupport extends BaseJerseyTest {
    /**
     * Bound on every facet request, so a request that never ends is reported and does not hang the run.
     */
    protected int readTimeoutMs() {
        return 60_000;
    }

    /**
     * Tag IDs by short name, for one tree. The stored name carries the tree's prefix, which keeps
     * names unique over all tests.
     */
    protected static class Tree {
        final String prefix;
        final Map<String, String> idByName = new LinkedHashMap<>();
        private final Map<String, String> unusedIds = new HashMap<>();
        private final Set<String> unreadable = new HashSet<>();

        Tree(String prefix) {
            this.prefix = prefix;
        }

        /**
         * The same tags for a caller who cannot read some of them.
         */
        Tree withUnreadable(String... names) {
            Tree view = new Tree(prefix);
            view.idByName.putAll(idByName);
            view.unreadable.addAll(Arrays.asList(names));
            return view;
        }

        /**
         * The ID of a tag, or a well-formed ID no tag has when the name was never created.
         */
        String id(String name) {
            String id = idByName.get(name);
            return id != null ? id : unusedIds.computeIfAbsent(name, k -> UUID.randomUUID().toString());
        }

        boolean isReadable(String name) {
            return idByName.containsKey(name) && !unreadable.contains(name);
        }

        List<String> readableNames() {
            return idByName.keySet().stream().filter(this::isReadable).toList();
        }

        String nameOf(String id) {
            for (Map.Entry<String, String> entry : idByName.entrySet()) {
                if (entry.getValue().equals(id)) {
                    return entry.getKey();
                }
            }
            return Assertions.fail("'" + id + "' is not the ID of a tag of this test");
        }
    }

    /**
     * A selection by short tag names.
     */
    protected record Selection(String mode, List<String> selected, List<String> excluded) {
        static Selection and(String... names) {
            return new Selection("and", Arrays.asList(names), Collections.emptyList());
        }

        static Selection or(String... names) {
            return new Selection("or", Arrays.asList(names), Collections.emptyList());
        }

        Selection without(String... names) {
            return new Selection(mode, selected, Arrays.asList(names));
        }
    }

    /**
     * A facet answer with short tag names in place of IDs.
     */
    protected record Answer(int total, Map<String, Integer> facets, Map<String, Integer> subtreeFacets) {
    }

    protected static Map<String, Integer> counts(Object... namesAndCounts) {
        Map<String, Integer> result = new TreeMap<>();
        for (int i = 0; i < namesAndCounts.length; i += 2) {
            result.put((String) namesAndCounts[i], (Integer) namesAndCounts[i + 1]);
        }
        return result;
    }

    // ---- fixtures

    protected String newUser(String username) {
        clientUtil.createUser(username);
        return clientUtil.login(username);
    }

    protected void tag(String token, Tree tree, String name, String parentName) {
        Form form = new Form().param("name", tree.prefix + name).param("color", "#336699");
        if (parentName != null) {
            form.param("parent", tree.id(parentName));
        }
        String id = target().path("/tag").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(form), JsonObject.class).getString("id");
        tree.idByName.put(name, id);
    }

    protected String document(String token, Tree tree, String... tagNames) {
        Form form = new Form().param("title", tree.prefix + " " + String.join(" ", tagNames)).param("language", "eng");
        for (String tagName : tagNames) {
            form.param("tags", tree.id(tagName));
        }
        return target().path("/document").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(form), JsonObject.class).getString("id");
    }

    protected void trash(String token, String documentId) {
        target().path("/document/" + documentId).request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .delete(JsonObject.class);
    }

    protected void shareTag(String token, Tree tree, String tagName, String username) {
        target().path("/acl").request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token)
                .put(Entity.form(new Form()
                        .param("source", tree.id(tagName))
                        .param("perm", "READ")
                        .param("target", username)
                        .param("type", "USER")), JsonObject.class);
    }

    // ---- the facet endpoint

    /**
     * Sends a facet request with raw parameter values; null leaves a parameter out.
     */
    protected Response facetResponse(String token, String tags, String mode, String... excludes) {
        WebTarget request = target().path("/tag/facets").property(ClientProperties.READ_TIMEOUT, readTimeoutMs());
        if (tags != null) {
            request = request.queryParam("tags", tags);
        }
        if (mode != null) {
            request = request.queryParam("mode", mode);
        }
        for (String exclude : excludes) {
            request = request.queryParam("exclude", exclude);
        }
        try {
            return token == null ? request.request().get()
                    : request.request().cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).get();
        } catch (ProcessingException e) {
            return noAnswer(e);
        }
    }

    private <T> T noAnswer(ProcessingException e) {
        for (Throwable cause = e; cause != null; cause = cause.getCause()) {
            if (cause instanceof SocketTimeoutException) {
                return Assertions.fail("TIMEOUT: no facet answer within " + readTimeoutMs() + " ms", e);
            }
        }
        return Assertions.fail("the facet request got no readable answer: " + e, e);
    }

    protected Answer facets(String token, Tree tree, String tags, String mode, String... excludes) {
        try (Response response = facetResponse(token, tags, mode, excludes)) {
            Assertions.assertEquals(200, response.getStatus(), "status of the facet request");
            JsonObject body = response.readEntity(JsonObject.class);
            return new Answer(integer(body.get("total"), "total"),
                    countMap(tree, body, "facets"), countMap(tree, body, "subtree_facets"));
        } catch (ProcessingException e) {
            return noAnswer(e);
        }
    }

    protected Answer facets(String token, Tree tree, Selection selection) {
        return facets(token, tree, ids(tree, selection.selected()), selection.mode(),
                selection.excluded().stream().map(tree::id).toArray(String[]::new));
    }

    protected static String ids(Tree tree, List<String> names) {
        return names.isEmpty() ? null : String.join(",", names.stream().map(tree::id).toList());
    }

    protected static Map<String, Integer> countMap(Tree tree, JsonObject body, String key) {
        Assertions.assertTrue(body.containsKey(key), "the answer must carry " + key);
        Map<String, Integer> result = new TreeMap<>();
        for (Map.Entry<String, JsonValue> entry : body.getJsonObject(key).entrySet()) {
            result.put(tree.nameOf(entry.getKey()), integer(entry.getValue(), key + " entry"));
        }
        return result;
    }

    protected static int integer(JsonValue value, String what) {
        Assertions.assertTrue(value instanceof JsonNumber && ((JsonNumber) value).isIntegral(),
                what + " must be an integer, was " + value);
        return ((JsonNumber) value).intValueExact();
    }

    // ---- the document list

    /**
     * Documents the list shows for a selection: document ID to the IDs in its {@code tags} array.
     */
    protected Map<String, Set<String>> listed(String token, Tree tree, Selection selection) {
        Assertions.assertTrue(!selection.selected().isEmpty()
                        && selection.selected().stream().allMatch(tree::isReadable)
                        && selection.excluded().stream().allMatch(tree::isReadable),
                "the list is comparable only for a selection of readable tags, not for " + selection);
        List<String> terms = new ArrayList<>();
        selection.selected().forEach(name -> terms.add("tag:" + tree.prefix + name));
        selection.excluded().forEach(name -> terms.add("!tag:" + tree.prefix + name));
        WebTarget request = target().path("/document/list").queryParam("limit", 100);
        request = request.queryParam("search", String.join(" ", terms));
        if ("or".equals(selection.mode())) {
            request = request.queryParam("search[tagMode]", "or");
        }
        JsonObject body = request.request()
                .cookie(TokenBasedSecurityFilter.COOKIE_NAME, token).get(JsonObject.class);
        Map<String, Set<String>> result = new HashMap<>();
        for (JsonObject document : body.getJsonArray("documents").getValuesAs(JsonObject.class)) {
            Set<String> tagIds = new HashSet<>();
            document.getJsonArray("tags").getValuesAs(JsonObject.class).forEach(tag -> tagIds.add(tag.getString("id")));
            result.put(document.getString("id"), tagIds);
        }
        Assertions.assertEquals(body.getInt("total"), result.size(), "the list must fit on one page");
        return result;
    }

    /**
     * The facet answer the document list implies for a selection. Without a selection, each tag is
     * looked up on its own with the same exclusions, because the list is comparable only with one.
     */
    protected Answer answerFromList(String token, Tree tree, Selection selection) {
        boolean none = selection.selected().isEmpty();
        Map<String, Set<String>> matching = none ? Map.of() : listed(token, tree, selection);
        Map<String, Integer> facets = new TreeMap<>();
        Map<String, Integer> subtreeFacets = new TreeMap<>();
        for (String name : tree.readableNames()) {
            if (selection.selected().contains(name)) {
                continue;
            }
            Map<String, Set<String>> inScope = new HashMap<>(listed(token, tree,
                    Selection.and(name).without(selection.excluded().toArray(String[]::new))));
            if (!none) {
                inScope.keySet().retainAll(matching.keySet());
            }
            int direct = (int) inScope.values().stream().filter(tagIds -> tagIds.contains(tree.id(name))).count();
            if (direct > 0) {
                facets.put(name, direct);
            }
            if (!inScope.isEmpty()) {
                subtreeFacets.put(name, inScope.size());
            }
        }
        return new Answer(matching.size(), facets, subtreeFacets);
    }

    // ---- assertions

    protected static void assertAnswer(String what, Answer expected, Answer actual) {
        Assertions.assertAll(what,
                () -> Assertions.assertEquals(expected.total(), actual.total(), what + ": total"),
                () -> Assertions.assertEquals(expected.facets(), actual.facets(), what + ": facets"),
                () -> Assertions.assertEquals(expected.subtreeFacets(), actual.subtreeFacets(),
                        what + ": subtree_facets"));
    }

    protected void assertFixture(String token, Tree tree, Selection selection, Answer expected) {
        assertAnswer("FIXTURE (document list) for " + selection, expected, answerFromList(token, tree, selection));
    }

    /**
     * The document list must agree with the expected numbers for every selection, and then so must the
     * facets.
     */
    protected void assertSelection(String token, Tree tree, Answer expected, Selection... selections) {
        for (Selection selection : selections) {
            assertFixture(token, tree, selection, expected);
        }
        assertFacets(token, tree, expected, selections);
    }

    /**
     * The facets must agree with the expected numbers for every selection.
     */
    protected void assertFacets(String token, Tree tree, Answer expected, Selection... selections) {
        Assertions.assertAll(Arrays.stream(selections).<Executable>map(selection -> () ->
                assertAnswer("FACETS for " + selection, expected, facets(token, tree, selection))));
    }
}
