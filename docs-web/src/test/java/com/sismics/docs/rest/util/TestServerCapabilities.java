package com.sismics.docs.rest.util;

import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Unit test of {@link ServerCapabilities}.
 */
public class TestServerCapabilities {

    @Test
    public void namesAreSorted() {
        ServerCapabilities capabilities = new ServerCapabilities()
                .add("sync-manifest")
                .add("device-tokens", () -> true)
                .add("file-range");

        Assertions.assertEquals(List.of("device-tokens", "file-range", "sync-manifest"), capabilities.names());
    }

    @Test
    public void emptyRegistryHasNoNames() {
        Assertions.assertEquals(List.of(), new ServerCapabilities().names());
    }

    @Test
    public void conditionalNameFollowsItsCondition() {
        AtomicBoolean enabled = new AtomicBoolean(false);
        ServerCapabilities capabilities = new ServerCapabilities()
                .add("typed-api")
                .add("native-signin", enabled::get);

        Assertions.assertEquals(List.of("typed-api"), capabilities.names());
        enabled.set(true);
        Assertions.assertEquals(List.of("native-signin", "typed-api"), capabilities.names());
        enabled.set(false);
        Assertions.assertEquals(List.of("typed-api"), capabilities.names());
    }

    @Test
    public void duplicateNameIsRefused() {
        ServerCapabilities capabilities = new ServerCapabilities().add("typed-api");

        Assertions.assertThrows(IllegalArgumentException.class, () -> capabilities.add("typed-api", () -> false));
        Assertions.assertEquals(List.of("typed-api"), capabilities.names());
    }

    @Test
    public void nameOutsideKebabCaseIsRefused() {
        for (String name : List.of("", "Typed-api", "typed_api", "typed api", "-typed", "typed-", "typed--api", "typed-api\n")) {
            Assertions.assertThrows(IllegalArgumentException.class, () -> new ServerCapabilities().add(name),
                    () -> "accepted \"" + name + "\"");
        }
    }

    @Test
    public void serverOffersTheTypedApi() {
        Assertions.assertTrue(ServerCapabilities.current().contains("typed-api"));
    }

    @Test
    public void serverAcceptsDeviceTokens() {
        Assertions.assertTrue(ServerCapabilities.current().contains("device-tokens"));
    }
}
