package com.sismics.docs.core.dao;

import com.sismics.docs.core.constant.MetadataType;
import com.sismics.docs.core.dao.dto.DocumentMetadataDto;
import com.sismics.docs.core.model.jpa.DocumentMetadata;
import com.sismics.util.context.ThreadLocalContext;

import jakarta.persistence.EntityManager;
import jakarta.persistence.Query;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Document metadata DAO.
 * 
 * @author bgamard
 */
public class DocumentMetadataDao {
    /**
     * Creates a new document metadata.
     *
     * @param documentMetadata Document metadata
     * @return New ID
     */
    public String create(DocumentMetadata documentMetadata) {
        // Create the UUID
        documentMetadata.setId(UUID.randomUUID().toString());

        // Create the document metadata
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        em.persist(documentMetadata);

        return documentMetadata.getId();
    }

    /**
     * Updates a document metadata.
     *
     * @param documentMetadata Document metadata
     * @return Updated document metadata
     */
    public DocumentMetadata update(DocumentMetadata documentMetadata) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();

        // Get the document metadata
        Query q = em.createQuery("select u from DocumentMetadata u where u.id = :id");
        q.setParameter("id", documentMetadata.getId());
        DocumentMetadata documentMetadataDb = (DocumentMetadata) q.getSingleResult();

        // Update the document metadata
        documentMetadataDb.setValue(documentMetadata.getValue());
        documentMetadataDb.setNumber(documentMetadata.getNumber());

        return documentMetadata;
    }

    /**
     * Counts the distinct active documents that reference a vocabulary entry value.
     * A document is counted when it carries a VOCABULARY metadata value equal to
     * {@code value} on any non-deleted metadata definition whose referenced
     * vocabulary is {@code vocabularyName}. A document carrying the same value under
     * several such definitions is counted once (distinct-document semantics), and
     * soft-deleted documents are excluded (active documents only).
     *
     * @param vocabularyName Referenced vocabulary name
     * @param value Vocabulary entry value
     * @return Distinct active-document reference count
     */
    public long getVocabularyValueUsageCount(String vocabularyName, String value) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        StringBuilder sb = new StringBuilder("select count(distinct dm.DME_IDDOCUMENT_C)");
        sb.append(" from T_DOCUMENT_METADATA dm");
        sb.append(" join T_METADATA m on m.MET_ID_C = dm.DME_IDMETADATA_C");
        sb.append("   and m.MET_DELETEDATE_D is null");
        sb.append("   and m.MET_TYPE_C = 'VOCABULARY'");
        sb.append("   and m.MET_VOCABULARY_C = :vocabularyName");
        sb.append(" join T_DOCUMENT d on d.DOC_ID_C = dm.DME_IDDOCUMENT_C");
        sb.append("   and d.DOC_DELETEDATE_D is null");
        sb.append(" where dm.DME_VALUE_C = :value");

        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("vocabularyName", vocabularyName);
        q.setParameter("value", value);
        return ((Number) q.getSingleResult()).longValue();
    }

    /**
     * Returns the list of all metadata values on a document.
     *
     * @param documentId Document ID
     * @return List of metadata
     */
    @SuppressWarnings("unchecked")
    public List<DocumentMetadataDto> getByDocumentId(String documentId) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        StringBuilder sb = new StringBuilder("select dm.DME_ID_C, dm.DME_IDDOCUMENT_C, dm.DME_IDMETADATA_C, dm.DME_VALUE_C, m.MET_TYPE_C");
        sb.append(" from T_DOCUMENT_METADATA dm, T_METADATA m ");
        sb.append(" where dm.DME_IDMETADATA_C = m.MET_ID_C and dm.DME_IDDOCUMENT_C = :documentId and m.MET_DELETEDATE_D is null");

        // Perform the search
        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("documentId", documentId);
        return assemble(q.getResultList());
    }

    /**
     * Returns the next stored values of INTEGER, FLOAT and DATE definitions that carry no number, ordered
     * by ID. Values of trashed documents are included: restoring a document does not write its metadata.
     *
     * @param afterId Only return values whose ID sorts after this one (empty string to start)
     * @param limit Maximum number of values
     * @return List of metadata
     */
    @SuppressWarnings("unchecked")
    public List<DocumentMetadataDto> findWithoutNumber(String afterId, int limit) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        StringBuilder sb = new StringBuilder("select dm.DME_ID_C, dm.DME_IDDOCUMENT_C, dm.DME_IDMETADATA_C, dm.DME_VALUE_C, m.MET_TYPE_C");
        sb.append(" from T_DOCUMENT_METADATA dm");
        sb.append(" join T_METADATA m on m.MET_ID_C = dm.DME_IDMETADATA_C");
        sb.append(" where m.MET_TYPE_C in ('INTEGER', 'FLOAT', 'DATE')");
        sb.append(" and dm.DME_NUMBER_N is null and dm.DME_VALUE_C is not null");
        sb.append(" and dm.DME_ID_C > :afterId");
        sb.append(" order by dm.DME_ID_C");

        Query q = em.createNativeQuery(sb.toString());
        q.setParameter("afterId", afterId);
        q.setMaxResults(limit);
        return assemble(q.getResultList());
    }

    /**
     * Stores the number of an existing value, unless the value has changed since it was read or already
     * has a number.
     *
     * @param id Document metadata ID
     * @param value Value the number was computed from
     * @param number Number
     * @return Number of rows written (0 or 1)
     */
    public int fillNumber(String id, String value, double number) {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Query q = em.createNativeQuery("update T_DOCUMENT_METADATA set DME_NUMBER_N = :number"
                + " where DME_ID_C = :id and DME_VALUE_C = :value and DME_NUMBER_N is null");
        q.setParameter("number", number);
        q.setParameter("id", id);
        q.setParameter("value", value);
        return q.executeUpdate();
    }

    /**
     * Assembles rows of (id, document ID, definition ID, value, definition type).
     *
     * @param l Rows
     * @return List of metadata
     */
    private List<DocumentMetadataDto> assemble(List<Object[]> l) {
        List<DocumentMetadataDto> dtoList = new ArrayList<>();
        for (Object[] o : l) {
            int i = 0;
            DocumentMetadataDto dto = new DocumentMetadataDto();
            dto.setId((String) o[i++]);
            dto.setDocumentId((String) o[i++]);
            dto.setMetadataId((String) o[i++]);
            dto.setValue((String) o[i++]);
            dto.setType(MetadataType.valueOf((String) o[i]));
            dtoList.add(dto);
        }
        return dtoList;
    }
}
