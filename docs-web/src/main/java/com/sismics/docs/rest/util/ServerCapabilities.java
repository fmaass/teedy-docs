package com.sismics.docs.rest.util;

import java.util.List;
import java.util.Map;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

/**
 * Names of the optional features this server offers, as {@code GET /app} lists them, so that a client can
 * ask for a feature instead of comparing version numbers.
 *
 * <p>To add a feature, add one line to {@link #SERVER} and describe the name in {@code docs/api.md}. A name
 * is part of the public API: once released, it is not renamed and keeps its meaning.</p>
 */
public final class ServerCapabilities {
    private static final Pattern KEBAB_CASE = Pattern.compile("[a-z0-9]+(-[a-z0-9]+)*");

    private static final ServerCapabilities SERVER = new ServerCapabilities()
            .add("typed-api")
            .add("device-tokens")
            ;

    private final SortedMap<String, BooleanSupplier> conditions = new TreeMap<>();

    ServerCapabilities() {
    }

    /**
     * Returns the features this server offers right now.
     *
     * @return Names, sorted and without duplicates
     */
    public static List<String> current() {
        return SERVER.names();
    }

    ServerCapabilities add(String name) {
        return add(name, () -> true);
    }

    /**
     * Adds a feature that is listed only while a condition holds.
     *
     * @param name Name in lowercase kebab-case
     * @param condition Asked on every call of {@link #names()}, from any request thread
     * @return This registry
     */
    ServerCapabilities add(String name, BooleanSupplier condition) {
        if (!KEBAB_CASE.matcher(name).matches()) {
            throw new IllegalArgumentException("Not in lowercase kebab-case: " + name);
        }
        if (conditions.putIfAbsent(name, condition) != null) {
            throw new IllegalArgumentException("Already registered: " + name);
        }
        return this;
    }

    List<String> names() {
        return conditions.entrySet().stream()
                .filter(entry -> entry.getValue().getAsBoolean())
                .map(Map.Entry::getKey)
                .toList();
    }
}
