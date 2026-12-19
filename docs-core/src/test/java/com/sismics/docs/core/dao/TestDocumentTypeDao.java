package com.sismics.docs.core.dao;

import com.sismics.docs.BaseTransactionalTest;
import com.sismics.docs.core.constant.MetadataType;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.DocumentType;
import com.sismics.docs.core.model.jpa.DocumentTypeMetadata;
import com.sismics.docs.core.model.jpa.Metadata;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import org.hibernate.Session;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.sql.SQLException;
import java.util.Date;
import java.util.List;
import java.util.OptionalLong;

/**
 * Tests what stops the deletion of a document type.
 */
public class TestDocumentTypeDao extends BaseTransactionalTest {
    private final DocumentTypeDao dao = new DocumentTypeDao();
    private String userId;
    private String typeId;
    private String documentId;

    /** Creates a type with one link, and a document that has the type. */
    private void createTypeInUse(String name) throws Exception {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        userId = createUser(name).getId();
        String metadataId = new MetadataDao().create(
                new Metadata().setName(name).setType(MetadataType.STRING), userId);
        typeId = dao.create(new DocumentType().setName(name), userId);
        dao.replaceMetadata(typeId, List.of(new DocumentTypeMetadata().setMetadataId(metadataId)));
        Document document = new Document();
        document.setUserId(userId);
        document.setLanguage("eng");
        document.setTitle(name);
        document.setCreateDate(new Date());
        documentId = new DocumentDao().create(document, userId);
        em.flush();
        em.createNativeQuery("update T_DOCUMENT set DOC_IDTYPE_C = :type where DOC_ID_C = :id")
                .setParameter("type", typeId).setParameter("id", documentId).executeUpdate();
    }

    /** A document in the trash counts; an unknown type is reported as absent. */
    @Test
    public void testATrashedDocumentKeepsTheType() throws Exception {
        createTypeInUse("doctype_dao_trash");
        ThreadLocalContext.get().getEntityManager()
                .createNativeQuery("update T_DOCUMENT set DOC_DELETEDATE_D = current_timestamp where DOC_ID_C = :id")
                .setParameter("id", documentId).executeUpdate();

        Assertions.assertEquals(OptionalLong.of(1), dao.delete(typeId, userId));
        Assertions.assertEquals(OptionalLong.empty(), dao.delete("unknown", userId));
    }

    /**
     * When the count saw no document, the foreign key still refuses the deletion, the links come back and
     * the transaction goes on. The state is 23503 on H2 and on PostgreSQL up to 17, and 23001 on
     * PostgreSQL 18.
     */
    @Test
    public void testARefusalByTheForeignKeyRestoresTheLinks() throws Exception {
        createTypeInUse("doctype_dao_key");

        SQLException refusal = ThreadLocalContext.get().getEntityManager().unwrap(Session.class)
                .doReturningWork(connection -> DocumentTypeDao.deleteRows(connection, typeId));

        Assertions.assertNotNull(refusal, "the document's foreign key must refuse the deletion");
        Assertions.assertTrue(List.of("23503", "23001").contains(refusal.getSQLState()), refusal.getSQLState());
        Assertions.assertEquals(1, count("select count(*) from T_DOCUMENT_TYPE where DTY_ID_C = :id", typeId));
        Assertions.assertEquals(1, count(
                "select count(*) from T_DOCUMENT_TYPE_METADATA where DTM_IDTYPE_C = :id", typeId),
                "the links deleted before the refusal must be back");
    }

    private static int count(String sql, String id) {
        return ((Number) ThreadLocalContext.get().getEntityManager().createNativeQuery(sql)
                .setParameter("id", id).getSingleResult()).intValue();
    }
}
