package com.sismics.docs.core.util;

import com.google.common.collect.Maps;
import com.sismics.docs.core.constant.MetadataType;
import com.sismics.docs.core.dao.DocumentMetadataDao;
import com.sismics.docs.core.dao.MetadataDao;
import com.sismics.docs.core.dao.VocabularyDao;
import com.sismics.docs.core.dao.criteria.MetadataCriteria;
import com.sismics.docs.core.dao.dto.DocumentMetadataDto;
import com.sismics.docs.core.dao.dto.MetadataDto;
import com.sismics.docs.core.model.jpa.DocumentMetadata;
import com.sismics.docs.core.model.jpa.Vocabulary;
import com.sismics.docs.core.util.jpa.SortCriteria;

import jakarta.json.Json;
import jakarta.json.JsonArrayBuilder;
import jakarta.json.JsonObjectBuilder;
import java.text.MessageFormat;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Metadata utilities.
 *
 * @author bgamard
 */
public class MetadataUtil {
    /**
     * Update custom metadata on a document.
     *
     * @param documentId Document ID
     * @param metadataIdList Metadata ID list
     * @param metadataValueList Metadata value list
     */
    public static void updateMetadata(String documentId, List<String> metadataIdList, List<String> metadataValueList) throws Exception {
        if (metadataIdList == null || metadataValueList == null || metadataIdList.isEmpty()) {
            return;
        }
        if (metadataIdList.size() != metadataValueList.size()) {
            throw new Exception("metadata_id and metadata_value must have the same length");
        }

        Map<String, String> newValues = Maps.newHashMap();
        for (int i = 0; i < metadataIdList.size(); i++) {
            newValues.put(metadataIdList.get(i), metadataValueList.get(i));
        }

        MetadataDao metadataDao = new MetadataDao();
        DocumentMetadataDao documentMetadataDao = new DocumentMetadataDao();
        List<MetadataDto> metadataDtoList = metadataDao.findByCriteria(new MetadataCriteria(), null);
        List<DocumentMetadataDto> documentMetadataDtoList = documentMetadataDao.getByDocumentId(documentId);

        // Index metadata definitions by ID for vocabulary lookup
        Map<String, MetadataDto> metadataById = Maps.newHashMap();
        for (MetadataDto metadataDto : metadataDtoList) {
            metadataById.put(metadataDto.getId(), metadataDto);
        }

        // Update existing values
        for (DocumentMetadataDto documentMetadataDto : documentMetadataDtoList) {
            if (newValues.containsKey(documentMetadataDto.getMetadataId())) {
                // Update the value
                String value = newValues.get(documentMetadataDto.getMetadataId());
                MetadataDto definition = metadataById.get(documentMetadataDto.getMetadataId());
                validateValue(documentMetadataDto.getType(), value,
                        definition == null ? null : definition.getVocabulary());
                updateValue(documentMetadataDto.getId(), documentMetadataDto.getType(), value);
                newValues.remove(documentMetadataDto.getMetadataId());
            } else {
                // Remove the value
                updateValue(documentMetadataDto.getId(), documentMetadataDto.getType(), null);
            }
        }

        // Create new values
        for (Map.Entry<String, String> entry : newValues.entrySet()) {
            // Search the metadata definition
            MetadataDto metadata = null;
            for (MetadataDto metadataDto : metadataDtoList) {
                if (metadataDto.getId().equals(entry.getKey())) {
                    metadata = metadataDto;
                    break;
                }
            }

            if (metadata == null) {
                throw new Exception(MessageFormat.format("Metadata not found: {0}", entry.getKey()));
            }

            // Add the value
            validateValue(metadata.getType(), entry.getValue(), metadata.getVocabulary());
            createValue(documentId, entry.getKey(), metadata.getType(), entry.getValue());
        }
    }

    /**
     * Merge custom metadata into a document: submitted values are written, named ones are cleared, and
     * every other stored value stays as it is, without being validated again. A stored value can stop
     * being valid (its vocabulary entry was deleted) and must still survive a save that is not about it.
     *
     * @param documentId Document ID
     * @param metadataIdList Metadata IDs to write (may be null)
     * @param metadataValueList Values, one per metadata ID (may be null)
     * @param clearedMetadataIds Metadata IDs to clear
     * @throws Exception On an unknown metadata ID, an invalid value, or lists of different lengths
     */
    public static void mergeMetadata(String documentId, List<String> metadataIdList, List<String> metadataValueList,
                                     Set<String> clearedMetadataIds) throws Exception {
        List<String> ids = metadataIdList == null ? List.of() : metadataIdList;
        List<String> values = metadataValueList == null ? List.of() : metadataValueList;
        if (ids.size() != values.size()) {
            throw new Exception("metadata_id and metadata_value must have the same length");
        }
        if (ids.isEmpty() && clearedMetadataIds.isEmpty()) {
            return;
        }

        Map<String, MetadataDto> metadataById = Maps.newHashMap();
        for (MetadataDto metadataDto : new MetadataDao().findByCriteria(new MetadataCriteria(), null)) {
            metadataById.put(metadataDto.getId(), metadataDto);
        }
        for (String metadataId : clearedMetadataIds) {
            if (!metadataById.containsKey(metadataId)) {
                throw new Exception(MessageFormat.format("Metadata not found: {0}", metadataId));
            }
        }
        Map<String, String> newValues = Maps.newHashMap();
        for (int i = 0; i < ids.size(); i++) {
            newValues.put(ids.get(i), values.get(i));
        }
        for (Map.Entry<String, String> entry : newValues.entrySet()) {
            MetadataDto metadata = metadataById.get(entry.getKey());
            if (metadata == null) {
                throw new Exception(MessageFormat.format("Metadata not found: {0}", entry.getKey()));
            }
            if (entry.getValue() == null) {
                // A parameter sent without an equals sign: storing it would clear the field unnamed.
                throw new Exception("metadata_value must be set");
            }
            validateValue(metadata.getType(), entry.getValue(), metadata.getVocabulary());
        }

        Set<String> storedMetadataIds = new HashSet<>();
        for (DocumentMetadataDto stored : new DocumentMetadataDao().getByDocumentId(documentId)) {
            storedMetadataIds.add(stored.getMetadataId());
            if (newValues.containsKey(stored.getMetadataId())) {
                updateValue(stored.getId(), stored.getType(), newValues.get(stored.getMetadataId()));
            } else if (clearedMetadataIds.contains(stored.getMetadataId())) {
                updateValue(stored.getId(), stored.getType(), null);
            }
        }
        for (Map.Entry<String, String> entry : newValues.entrySet()) {
            if (!storedMetadataIds.contains(entry.getKey())) {
                createValue(documentId, entry.getKey(), metadataById.get(entry.getKey()).getType(), entry.getValue());
            }
        }
    }

    /**
     * Clear every custom metadata value on a document (set each existing value to null).
     * Used by the update endpoint when the caller explicitly signals that the last set value
     * was removed — sending zero {@code metadata_id} params, which {@link #updateMetadata}
     * would otherwise treat as "leave unchanged".
     *
     * @param documentId Document ID
     */
    public static void clearMetadata(String documentId) {
        DocumentMetadataDao documentMetadataDao = new DocumentMetadataDao();
        for (DocumentMetadataDto documentMetadataDto : documentMetadataDao.getByDocumentId(documentId)) {
            updateValue(documentMetadataDto.getId(), documentMetadataDto.getType(), null);
        }
    }

    /**
     * Validate a custom metadata value.
     *
     * @param type Metadata type
     * @param value Value
     * @param vocabulary Referenced vocabulary name (only used when type is VOCABULARY)
     * @throws Exception In case of validation error
     */
    private static void validateValue(MetadataType type, String value, String vocabulary) throws Exception {
        switch (type) {
            case STRING:
            case BOOLEAN:
                return;
            case DATE:
                try {
                    Long.parseLong(value);
                } catch (NumberFormatException e) {
                    throw new Exception("Date value not parsable as timestamp");
                }
                break;
            case FLOAT:
                try {
                    Double.parseDouble(value);
                } catch (NumberFormatException e) {
                    throw new Exception("Float value not parsable");
                }
                break;
            case INTEGER:
                try {
                    Integer.parseInt(value);
                } catch (NumberFormatException e) {
                    throw new Exception("Integer value not parsable");
                }
                break;
            case VOCABULARY:
                if (vocabulary == null) {
                    throw new Exception("Vocabulary metadata has no referenced vocabulary");
                }
                boolean found = false;
                for (Vocabulary entry : new VocabularyDao().getByName(vocabulary)) {
                    if (entry.getValue().equals(value)) {
                        found = true;
                        break;
                    }
                }
                if (!found) {
                    throw new Exception(MessageFormat.format("Value ''{0}'' is not part of vocabulary ''{1}''", value, vocabulary));
                }
                break;
        }
    }

    /**
     * The number a custom metadata value is compared by. This is the only place that computes it: every
     * write of a value stores the result beside the value, and the startup backfill uses it too.
     *
     * <p>A DATE is its epoch milliseconds. A double is exact up to 2^53, so every INTEGER and every
     * calendar date in use is exact; a larger timestamp is stored as the nearest double.
     *
     * @param type Metadata type
     * @param value Stored value
     * @return The number, or null when there is none: no value, a type that is not compared as a number,
     *         or a FLOAT that is not finite
     * @throws NumberFormatException If the value cannot be read as its type
     */
    public static Double toNumber(MetadataType type, String value) {
        if (value == null) {
            return null;
        }
        switch (type) {
            case INTEGER:
                return (double) Integer.parseInt(value);
            case DATE:
                return (double) Long.parseLong(value);
            case FLOAT:
                double number = Double.parseDouble(value);
                return Double.isFinite(number) ? number : null;
            default:
                return null;
        }
    }

    /**
     * Create a custom metadata value on a document.
     *
     * @param documentId Document ID
     * @param metadataId Metadata ID
     * @param type Metadata type
     * @param value Value
     */
    private static void createValue(String documentId, String metadataId, MetadataType type, String value) {
        DocumentMetadataDao documentMetadataDao = new DocumentMetadataDao();
        DocumentMetadata documentMetadata = new DocumentMetadata();
        documentMetadata.setDocumentId(documentId);
        documentMetadata.setMetadataId(metadataId);
        documentMetadata.setValue(value);
        documentMetadata.setNumber(toNumber(type, value));
        documentMetadataDao.create(documentMetadata);
    }

    /**
     * Update a custom metadata value.
     *
     * @param documentMetadataId Document metadata ID
     * @param type Metadata type
     * @param value Value
     */
    private static void updateValue(String documentMetadataId, MetadataType type, String value) {
        DocumentMetadataDao documentMetadataDao = new DocumentMetadataDao();
        DocumentMetadata documentMetadata = new DocumentMetadata();
        documentMetadata.setId(documentMetadataId);
        documentMetadata.setValue(value);
        documentMetadata.setNumber(toNumber(type, value));
        documentMetadataDao.update(documentMetadata);
    }

    /**
     * Add custom metadata to a JSON response.
     *
     * @param json JSON
     * @param documentId Document ID
     */
    public static void addMetadata(JsonObjectBuilder json, String documentId) {
        DocumentMetadataDao documentMetadataDao = new DocumentMetadataDao();
        MetadataDao metadataDao = new MetadataDao();
        List<MetadataDto> metadataDtoList = metadataDao.findByCriteria(new MetadataCriteria(), new SortCriteria(1, true));
        List<DocumentMetadataDto> documentMetadataDtoList = documentMetadataDao.getByDocumentId(documentId);
        JsonArrayBuilder metadata = Json.createArrayBuilder();
        for (MetadataDto metadataDto : metadataDtoList) {
            JsonObjectBuilder meta = Json.createObjectBuilder()
                    .add("id", metadataDto.getId())
                    .add("name", metadataDto.getName())
                    .add("type", metadataDto.getType().name());
            if (metadataDto.getVocabulary() != null) {
                meta.add("vocabulary", metadataDto.getVocabulary());
            }
            for (DocumentMetadataDto documentMetadataDto : documentMetadataDtoList) {
                if (documentMetadataDto.getMetadataId().equals(metadataDto.getId())) {
                    if (documentMetadataDto.getValue() != null) {
                        switch (metadataDto.getType()) {
                            case STRING:
                            case VOCABULARY:
                                meta.add("value", documentMetadataDto.getValue());
                                break;
                            case BOOLEAN:
                                meta.add("value", Boolean.parseBoolean(documentMetadataDto.getValue()));
                                break;
                            case DATE:
                                meta.add("value", Long.parseLong(documentMetadataDto.getValue()));
                                break;
                            case FLOAT:
                                meta.add("value", Double.parseDouble(documentMetadataDto.getValue()));
                                break;
                            case INTEGER:
                                meta.add("value", Integer.parseInt(documentMetadataDto.getValue()));
                                break;
                        }
                    }
                }
            }
            metadata.add(meta);
        }
        json.add("metadata", metadata);
    }
}
