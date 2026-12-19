package com.sismics.docs.core.util;

import com.sismics.docs.BaseTransactionalTest;
import com.sismics.docs.core.constant.MetadataType;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.DocumentMetadataDao;
import com.sismics.docs.core.dao.MetadataDao;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.DocumentMetadata;
import com.sismics.docs.core.model.jpa.Metadata;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.Date;
import java.util.List;
import java.util.Set;

/**
 * The comparable number stored beside a custom metadata value: what it is for each type, and that every
 * write of a value keeps it in step.
 */
public class TestMetadataNumber extends BaseTransactionalTest {

    /** 1 July 2026 00:00 UTC in epoch milliseconds. */
    private static final String DATE = "1782864000000";

    @Test
    public void numberOfAnInteger() {
        Assertions.assertEquals(42d, MetadataUtil.toNumber(MetadataType.INTEGER, "42"));
        Assertions.assertEquals(0d, MetadataUtil.toNumber(MetadataType.INTEGER, "0"));
        Assertions.assertEquals(-2147483648d, MetadataUtil.toNumber(MetadataType.INTEGER, "-2147483648"));
        Assertions.assertEquals(2147483647d, MetadataUtil.toNumber(MetadataType.INTEGER, "2147483647"));
    }

    @Test
    public void numberOfADateIsItsEpochMilliseconds() {
        Assertions.assertEquals(1782864000000d, MetadataUtil.toNumber(MetadataType.DATE, DATE));
        Assertions.assertEquals(-1d, MetadataUtil.toNumber(MetadataType.DATE, "-1"));
        // 2^53 is the last value below which every long is exact; above it the nearest double is stored.
        Assertions.assertEquals(9007199254740992d, MetadataUtil.toNumber(MetadataType.DATE, "9007199254740992"));
        Assertions.assertEquals(9223372036854775807d, MetadataUtil.toNumber(MetadataType.DATE, "9223372036854775807"));
    }

    @Test
    public void numberOfAFloatIsStoredOnlyWhenFinite() {
        Assertions.assertEquals(-3.25d, MetadataUtil.toNumber(MetadataType.FLOAT, "-3.25"));
        Assertions.assertEquals(1500d, MetadataUtil.toNumber(MetadataType.FLOAT, "1.5e3"));
        for (String value : List.of("NaN", "Infinity", "-Infinity", "1e400")) {
            Assertions.assertNull(MetadataUtil.toNumber(MetadataType.FLOAT, value), value);
        }
    }

    @Test
    public void otherTypesAndMissingValuesHaveNoNumber() {
        for (MetadataType type : List.of(MetadataType.STRING, MetadataType.BOOLEAN, MetadataType.VOCABULARY)) {
            Assertions.assertNull(MetadataUtil.toNumber(type, "42"), type.name());
        }
        for (MetadataType type : MetadataType.values()) {
            Assertions.assertNull(MetadataUtil.toNumber(type, null), type.name());
        }
    }

    @Test
    public void unreadableValuesAreRefused() {
        Assertions.assertThrows(NumberFormatException.class, () -> MetadataUtil.toNumber(MetadataType.INTEGER, "2147483648"));
        Assertions.assertThrows(NumberFormatException.class, () -> MetadataUtil.toNumber(MetadataType.DATE, "2026-07-01"));
        Assertions.assertThrows(NumberFormatException.class, () -> MetadataUtil.toNumber(MetadataType.FLOAT, "1,5"));
        Assertions.assertThrows(NumberFormatException.class, () -> MetadataUtil.toNumber(MetadataType.FLOAT, ""));
    }

    /**
     * The number follows the value through create, change, a change to a non-finite value, omission from an
     * update (which empties the value) and a clear.
     */
    @Test
    public void everyWriteKeepsTheNumberInStep() throws Exception {
        String documentId = createDocument();
        String integerId = createDefinition("number-int", MetadataType.INTEGER);
        String floatId = createDefinition("number-float", MetadataType.FLOAT);
        String dateId = createDefinition("number-date", MetadataType.DATE);
        String stringId = createDefinition("number-string", MetadataType.STRING);
        List<String> ids = List.of(integerId, floatId, dateId, stringId);

        MetadataUtil.updateMetadata(documentId, ids, List.of("42", "1.5", DATE, "42"));
        assertNumbers(documentId, ids, 42d, 1.5d, 1782864000000d, null);

        MetadataUtil.updateMetadata(documentId, ids, List.of("-7", "2.5", "0", "43"));
        assertNumbers(documentId, ids, -7d, 2.5d, 0d, null);

        // The date is left out, which empties it; the float stays stored but has no number.
        MetadataUtil.updateMetadata(documentId, List.of(integerId, floatId), List.of("8", "NaN"));
        assertNumbers(documentId, ids, 8d, null, null, null);
        Assertions.assertEquals("NaN", stored(documentId, floatId)[0], "the non-finite value itself is kept");

        MetadataUtil.updateMetadata(documentId, ids, List.of("9", "3.5", DATE, "x"));
        MetadataUtil.clearMetadata(documentId);
        assertNumbers(documentId, ids, null, null, null, null);
    }

    /**
     * A partial save creates, changes and clears the number together with the value, and leaves the number
     * of a field it does not name alone.
     */
    @Test
    public void partialSaveKeepsTheNumberInStep() throws Exception {
        String documentId = createDocument();
        String integerId = createDefinition("number-partial-int", MetadataType.INTEGER);
        String floatId = createDefinition("number-partial-float", MetadataType.FLOAT);
        String dateId = createDefinition("number-partial-date", MetadataType.DATE);
        List<String> ids = List.of(integerId, floatId, dateId);

        MetadataUtil.mergeMetadata(documentId, ids, List.of("42", "1.5", DATE), Set.of());
        assertNumbers(documentId, ids, 42d, 1.5d, 1782864000000d);

        MetadataUtil.mergeMetadata(documentId, List.of(integerId), List.of("-7"), Set.of());
        assertNumbers(documentId, ids, -7d, 1.5d, 1782864000000d);

        MetadataUtil.mergeMetadata(documentId, List.of(integerId), List.of("8"), Set.of(dateId));
        assertNumbers(documentId, ids, 8d, 1.5d, null);
        Assertions.assertNull(stored(documentId, dateId)[0], "the cleared value itself is gone");
    }

    /**
     * {@link DocumentMetadataDao#update} copies fields one by one, so a field without a copy line would
     * silently not be saved.
     */
    @Test
    public void daoUpdateCopiesValueAndNumber() throws Exception {
        String documentId = createDocument();
        String definitionId = createDefinition("number-dao", MetadataType.INTEGER);
        DocumentMetadata created = new DocumentMetadata().setMetadataId(definitionId).setValue("1").setNumber(1d);
        created.setDocumentId(documentId);
        DocumentMetadataDao dao = new DocumentMetadataDao();
        String id = dao.create(created);
        flushAndClear();

        DocumentMetadata change = new DocumentMetadata().setValue("2").setNumber(2d);
        change.setId(id);
        dao.update(change);

        Assertions.assertArrayEquals(new Object[]{"2", 2d}, stored(documentId, definitionId));
    }

    private static void assertNumbers(String documentId, List<String> definitionIds, Double... expected) {
        for (int i = 0; i < expected.length; i++) {
            Assertions.assertEquals(expected[i], stored(documentId, definitionIds.get(i))[1], "definition " + i);
        }
    }

    /** The stored (value, number) of one definition on a document, read from the table. */
    private static Object[] stored(String documentId, String definitionId) {
        flushAndClear();
        return (Object[]) ThreadLocalContext.get().getEntityManager().createNativeQuery(
                        "select DME_VALUE_C, DME_NUMBER_N from T_DOCUMENT_METADATA"
                                + " where DME_IDDOCUMENT_C = :documentId and DME_IDMETADATA_C = :definitionId")
                .setParameter("documentId", documentId)
                .setParameter("definitionId", definitionId)
                .getSingleResult();
    }

    private static void flushAndClear() {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        em.flush();
        em.clear();
    }

    private static String createDefinition(String name, MetadataType type) {
        Metadata metadata = new Metadata();
        metadata.setName(name);
        metadata.setType(type);
        return new MetadataDao().create(metadata, "admin");
    }

    private static String createDocument() {
        Document document = new Document();
        document.setUserId("admin");
        document.setLanguage("eng");
        document.setTitle("Metadata numbers");
        document.setCreateDate(new Date());
        return new DocumentDao().create(document, "admin");
    }
}
