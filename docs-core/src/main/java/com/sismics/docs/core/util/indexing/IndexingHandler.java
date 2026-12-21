package com.sismics.docs.core.util.indexing;

import com.sismics.docs.core.constant.PermType;
import com.sismics.docs.core.dao.criteria.DocumentCriteria;
import com.sismics.docs.core.dao.dto.DocumentDto;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.File;
import com.sismics.docs.core.util.jpa.PaginatedList;
import com.sismics.docs.core.util.jpa.SortCriteria;

import java.util.Collection;
import java.util.List;

/**
 * Indexing handler.
 *
 * @author bgamard
 */
public interface IndexingHandler {
    /**
     * Return true if this indexing handler can start.
     *
     * @return True if able to start
     */
    boolean accept();

    /**
     * Start the indexing handler.
     *
     * @throws Exception e
     */
    void startUp() throws Exception;

    /**
     * Shutdown the indexing handler.
     */
    void shutDown();

    /**
     * Clear the index. It counts as incomplete until {@link #markIndexComplete()}.
     *
     * @return true if the write durably committed
     */
    boolean clearIndex();

    /**
     * Record that the index holds everything the current format version indexes.
     *
     * @return true if the write durably committed
     */
    boolean markIndexComplete();

    /**
     * Index a list of documents.
     *
     * @param documentList All documents
     * @return true if the write durably committed
     */
    boolean createDocuments(List<Document> documentList);

    /**
     * Index a list of files.
     *
     * @param fileList All files
     * @return true if the write durably committed
     */
    boolean createFiles(List<File> fileList);

    /**
     * Index a new document.
     *
     * @param document Document
     */
    void createDocument(Document document);

    /**
     * Index a new file.
     *
     * @param file File
     * @return true if the write durably committed, false if it failed (so the caller can decline to record
     *         the file's processing as complete — issue #159)
     */
    boolean createFile(File file);

    /**
     * Update an indexed document.
     *
     * @param document Document
     */
    void updateDocument(Document document);

    /**
     * Update an indexed file (keyed upsert, idempotent on re-run).
     *
     * @param file File
     * @return true if the write durably committed, false if it failed (so the caller can decline to record
     *         the file's processing as complete — issue #159)
     */
    boolean updateFile(File file);

    /**
     * Delete a file or a document.
     *
     * @param id ID
     */
    void deleteDocument(String id);

    /**
     * Delete files and documents.
     *
     * @param ids IDs
     */
    void deleteDocuments(Collection<String> ids);

    /**
     * Create an ACL.
     *
     * @param sourceId Source ID
     * @param perm Permission type
     * @param targetId Target ID
     */
    void createAcl(String sourceId, PermType perm, String targetId);

    /**
     * Delete an ACL.
     *
     * @param sourceId Source ID
     * @param perm Permission type
     * @param targetId Target ID
     */
    void deleteAcl(String sourceId, PermType perm, String targetId);

    /**
     * Searches documents by criteria.
     *
     * @param paginatedList List of documents (updated by side effects)
     * @param suggestionList Suggestion of search query (updated by side effects)
     * @param criteria Search criteria
     * @param sortCriteria Sort criteria
     * @throws Exception e
     */
    void findByCriteria(PaginatedList<DocumentDto> paginatedList, List<String> suggestionList, DocumentCriteria criteria, SortCriteria sortCriteria) throws Exception;
}
