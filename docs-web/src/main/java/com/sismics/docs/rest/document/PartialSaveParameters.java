package com.sismics.docs.rest.document;

import com.sismics.rest.exception.ClientException;
import jakarta.ws.rs.core.MultivaluedMap;

import java.text.MessageFormat;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * The form parameters that only concern a partial document save: {@code partial} itself and
 * {@code clear}, which names the fields to unset. Without {@code partial=true} the other two members
 * are empty, whatever the form says.
 *
 * @param partial            True when nothing may change but what the form names
 * @param clearedFields      Document fields to clear, by form parameter name
 * @param clearedMetadataIds Custom metadata definition ids to clear, not yet checked for existence:
 *                           that is told only to somebody who may write the document
 */
record PartialSaveParameters(boolean partial, Set<String> clearedFields, Set<String> clearedMetadataIds) {
    /** Title, language and creation date are missing on purpose: a document always has them. */
    private static final Set<String> CLEARABLE_FIELDS = Set.of("description", "subject", "identifier",
            "publisher", "format", "source", "type", "coverage", "rights", "tags", "relations");

    /** Names a custom metadata field: this prefix, then the definition id. */
    private static final String METADATA_PREFIX = "metadata:";

    static PartialSaveParameters parse(MultivaluedMap<String, String> form) {
        if (!parseSwitch(form)) {
            return new PartialSaveParameters(false, Set.of(), Set.of());
        }
        if (Boolean.parseBoolean(form.getFirst("metadata_reset"))) {
            // It would also clear the values the caller does not know about.
            throw invalid("{0} cannot be used in a partial save, name the fields in clear", "metadata_reset");
        }

        Set<String> fields = new HashSet<>();
        Set<String> metadataIds = new HashSet<>();
        for (String name : form.getOrDefault("clear", List.of())) {
            boolean submitted;
            if (name != null && name.startsWith(METADATA_PREFIX)) {
                String metadataId = name.substring(METADATA_PREFIX.length());
                metadataIds.add(metadataId);
                submitted = form.getOrDefault("metadata_id", List.of()).contains(metadataId);
            } else if (name != null && CLEARABLE_FIELDS.contains(name)) {
                fields.add(name);
                submitted = form.containsKey(name);
            } else {
                throw invalid("{0} is not a field that can be cleared", name);
            }
            if (submitted) {
                throw invalid("{0} cannot be both submitted and cleared", name);
            }
        }
        return new PartialSaveParameters(true, fields, metadataIds);
    }

    /**
     * Anything but true or false is refused: taken as false, it would turn a save meant to keep the
     * other fields into one that replaces them. Repeated values that disagree are refused for the same
     * reason: whichever of them won, the request also asked for the opposite.
     */
    private static boolean parseSwitch(MultivaluedMap<String, String> form) {
        List<String> values = form.getOrDefault("partial", List.of());
        if (values.isEmpty()) {
            return false;
        }
        String first = values.get(0);
        for (String value : values) {
            if (!"true".equalsIgnoreCase(value) && !"false".equalsIgnoreCase(value)) {
                throw invalid("{0} must be true or false", "partial");
            }
            if (!value.equalsIgnoreCase(first)) {
                throw invalid("{0} must not be both true and false", "partial");
            }
        }
        return Boolean.parseBoolean(first);
    }

    private static ClientException invalid(String message, String name) {
        return new ClientException("ValidationError", MessageFormat.format(message, name));
    }
}
