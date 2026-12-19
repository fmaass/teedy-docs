package com.sismics.docs.core.dao;

import com.sismics.docs.core.constant.AuditLogType;
import com.sismics.docs.core.model.jpa.DocumentType;
import com.sismics.docs.core.model.jpa.DocumentTypeMetadata;
import com.sismics.docs.core.util.AuditLogUtil;
import com.sismics.util.context.ThreadLocalContext;
import org.hibernate.Session;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.util.List;
import java.util.OptionalLong;
import java.util.UUID;

/**
 * Document type DAO.
 */
public class DocumentTypeDao {
    /**
     * Creates a document type.
     *
     * @param documentType Document type
     * @param userId User ID
     * @return New ID
     */
    public String create(DocumentType documentType, String userId) {
        documentType.setId(UUID.randomUUID().toString());
        ThreadLocalContext.get().getEntityManager().persist(documentType);
        AuditLogUtil.create(documentType, AuditLogType.CREATE, userId);
        return documentType.getId();
    }

    /**
     * Records the changes made to a document type returned by {@link #getByIdForUpdate}.
     *
     * @param documentType Document type
     * @param userId User ID
     */
    public void update(DocumentType documentType, String userId) {
        ThreadLocalContext.get().getEntityManager().merge(documentType);
        AuditLogUtil.create(documentType, AuditLogType.UPDATE, userId);
    }

    /**
     * Gets a document type by its ID and locks its row until the end of the transaction.
     *
     * <p>Whatever makes something refer to a type has to take this lock first, as {@link #delete} does:
     * H2 checks a foreign key against committed rows only and does not wait for another transaction, so
     * without the lock a type could be deleted while a document is taking it.</p>
     *
     * @param id Document type ID
     * @return Document type, or null
     */
    public DocumentType getByIdForUpdate(String id) {
        return ThreadLocalContext.get().getEntityManager().createQuery(
                "select t from DocumentType t where t.id = :id", DocumentType.class)
                .setParameter("id", id)
                .setLockMode(LockModeType.PESSIMISTIC_WRITE)
                .getResultList().stream().findFirst().orElse(null);
    }

    /**
     * Checks whether another document type has a name, ignoring case.
     *
     * @param name Name without surrounding spaces, as names are stored
     * @param exceptId ID of the type that may keep the name, or null
     * @return True if the name is taken
     */
    public boolean isNameTaken(String name, String exceptId) {
        // Compared here rather than with lower(), which folds differently from one database to another
        return ThreadLocalContext.get().getEntityManager().createQuery(
                "select t.id, t.name from DocumentType t", Object[].class)
                .getResultList().stream()
                .anyMatch(type -> !type[0].equals(exceptId) && name.equalsIgnoreCase((String) type[1]));
    }

    /**
     * Returns all document types in their order, then by name.
     *
     * @return Document types
     */
    public List<DocumentType> findAll() {
        return ThreadLocalContext.get().getEntityManager().createQuery(
                "select t from DocumentType t order by t.order, lower(t.name), t.id", DocumentType.class)
                .getResultList();
    }

    /**
     * Returns the metadata definitions of all document types, in their order within each type.
     *
     * @return Links
     */
    public List<DocumentTypeMetadata> findAllMetadata() {
        return ThreadLocalContext.get().getEntityManager().createQuery(
                "select l from DocumentTypeMetadata l order by l.documentTypeId, l.order", DocumentTypeMetadata.class)
                .getResultList();
    }

    /**
     * Replaces the metadata definitions of a document type. The list order becomes their order.
     *
     * @param id Document type ID
     * @param links Links, of which only the definition and the required flag are read
     */
    public void replaceMetadata(String id, List<DocumentTypeMetadata> links) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        em.createQuery("delete from DocumentTypeMetadata l where l.documentTypeId = :id")
                .setParameter("id", id)
                .executeUpdate();
        int order = 0;
        for (DocumentTypeMetadata link : links) {
            em.persist(link.setId(UUID.randomUUID().toString()).setDocumentTypeId(id).setOrder(order++));
        }
    }

    /**
     * Returns the position after the last document type. If the last one already has the largest
     * possible number, all types are first renumbered in their current order.
     *
     * @return Next position
     */
    public int getNextOrder() {
        Integer last = ThreadLocalContext.get().getEntityManager()
                .createQuery("select max(t.order) from DocumentType t", Integer.class)
                .getSingleResult();
        if (last == null) {
            return 0;
        }
        if (last < Integer.MAX_VALUE) {
            return last + 1;
        }
        int order = 0;
        for (DocumentType documentType : findAll()) {
            documentType.setOrder(order++);
        }
        return order;
    }

    /**
     * Deletes a document type and its links for good, unless a document uses it. Trashed documents
     * count: restoring one must bring it back with its type.
     *
     * @param id Document type ID
     * @param userId User ID
     * @return Number of documents using the type, zero when it was deleted, or empty when there is no such type
     */
    public OptionalLong delete(String id, String userId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        DocumentType documentType = getByIdForUpdate(id);
        if (documentType == null) {
            return OptionalLong.empty();
        }
        long count = countDocuments(id);
        if (count > 0) {
            return OptionalLong.of(count);
        }
        em.flush();
        SQLException refusal = em.unwrap(Session.class).doReturningWork(connection -> deleteRows(connection, id));
        if (refusal != null) {
            // A document took the type without locking it first. The foreign key saw it, so a second
            // count does too.
            count = countDocuments(id);
            if (count == 0) {
                throw new PersistenceException(refusal);
            }
            return OptionalLong.of(count);
        }
        em.detach(documentType);
        AuditLogUtil.create(documentType, AuditLogType.DELETE, userId);
        return OptionalLong.of(0);
    }

    private long countDocuments(String id) {
        return ((Number) ThreadLocalContext.get().getEntityManager()
                .createNativeQuery("select count(*) from T_DOCUMENT where DOC_IDTYPE_C = :id")
                .setParameter("id", id)
                .getSingleResult()).longValue();
    }

    /**
     * Deletes the rows of a type behind a savepoint: a refused deletion must give the links back, and
     * PostgreSQL accepts no further statement in a transaction until the failed one is rolled back.
     *
     * @param connection Connection
     * @param id Document type ID
     * @return The refusal by a foreign key that still refers to the type, or null when it was deleted
     * @throws SQLException On any other error
     */
    static SQLException deleteRows(Connection connection, String id) throws SQLException {
        Savepoint savepoint = connection.setSavepoint();
        try (PreparedStatement links = connection.prepareStatement(
                "delete from T_DOCUMENT_TYPE_METADATA where DTM_IDTYPE_C = ?")) {
            links.setString(1, id);
            links.executeUpdate();
        }
        try (PreparedStatement type = connection.prepareStatement(
                "delete from T_DOCUMENT_TYPE where DTY_ID_C = ?")) {
            type.setString(1, id);
            type.executeUpdate();
            return null;
        } catch (SQLException e) {
            // H2 and PostgreSQL up to 17 report a restricting foreign key as 23503, PostgreSQL 18 as 23001
            if (!"23503".equals(e.getSQLState()) && !"23001".equals(e.getSQLState())) {
                throw e;
            }
            connection.rollback(savepoint);
            return e;
        }
    }
}
