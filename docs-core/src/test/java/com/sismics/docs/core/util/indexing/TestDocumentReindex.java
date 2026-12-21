package com.sismics.docs.core.util.indexing;

import com.sismics.docs.BaseTransactionalTest;
import com.sismics.docs.core.dao.CommentDao;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.FileDao;
import com.sismics.docs.core.dao.criteria.DocumentCriteria;
import com.sismics.docs.core.dao.dto.DocumentDto;
import com.sismics.docs.core.dao.dto.TagDto;
import com.sismics.docs.core.event.DocumentCreatedAsyncEvent;
import com.sismics.docs.core.event.DocumentReindexAsyncEvent;
import com.sismics.docs.core.event.IndexEntriesDeletedAsyncEvent;
import com.sismics.docs.core.event.RebuildIndexAsyncEvent;
import com.sismics.docs.core.listener.async.DocumentCreatedAsyncListener;
import com.sismics.docs.core.listener.async.DocumentReindexAsyncListener;
import com.sismics.docs.core.listener.async.RebuildIndexAsyncListener;
import com.sismics.docs.core.model.context.AppContext;
import com.sismics.docs.core.model.jpa.Comment;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.File;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.util.CleanupStorageUtil;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.docs.core.util.jpa.PaginatedList;
import com.sismics.docs.core.util.jpa.PaginatedLists;
import com.sismics.docs.core.util.jpa.SortCriteria;
import com.sismics.util.context.ThreadLocalContext;
import org.apache.lucene.analysis.standard.StandardAnalyzer;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * The index-only refresh of documents, and the matching of tag names.
 */
public class TestDocumentReindex extends BaseTransactionalTest {
    private User user;

    private LuceneIndexingHandler handler;

    @BeforeEach
    public void createFixtures() throws Exception {
        user = createUser("reindex_" + UUID.randomUUID().toString().substring(0, 8));
        handler = (LuceneIndexingHandler) AppContext.getInstance().getIndexingHandler();
    }

    /** Creation and refresh delivered twice, in any order, leave one entry. */
    @Test
    public void redeliveredEventsLeaveOneEntry() throws Exception {
        String term = uniqueTerm();
        String documentId = createDocument();
        addComment(documentId, term);
        TransactionUtil.commit();

        DocumentCreatedAsyncEvent createdEvent = new DocumentCreatedAsyncEvent();
        createdEvent.setDocumentId(documentId);
        createdEvent.setUserId(user.getId());
        for (int i = 0; i < 2; i++) {
            new DocumentReindexAsyncListener().on(new DocumentReindexAsyncEvent(List.of(documentId), true));
            new DocumentCreatedAsyncListener().on(createdEvent);
        }
        Assertions.assertEquals(1, handler.countIndexedDocuments(documentId));
        Assertions.assertEquals(1, search(term));
    }

    /** An event for a document that is unknown or in the trash writes nothing. */
    @Test
    public void anEventForADeletedDocumentWritesNothing() throws Exception {
        String trashedId = createDocument();
        new DocumentDao().delete(trashedId, user.getId());
        String unknownId = UUID.randomUUID().toString();
        new DocumentReindexAsyncListener().on(new DocumentReindexAsyncEvent(List.of(trashedId, unknownId), true));
        Assertions.assertEquals(0, handler.countIndexedDocuments(trashedId));
        Assertions.assertEquals(0, handler.countIndexedDocuments(unknownId));
        new DocumentReindexAsyncListener().on(new IndexEntriesDeletedAsyncEvent(List.of(unknownId)));
    }

    /** A document restored after a rebuild skipped it gets its files back too. */
    @Test
    public void aRestoreReturnsTheFilesToTheIndex() throws Exception {
        String term = uniqueTerm();
        String documentId = createDocument();
        String fileId = createFile(documentId, term);
        new DocumentDao().delete(documentId, user.getId());
        TransactionUtil.commit();
        Assertions.assertEquals(0, handler.countIndexedDocuments(fileId), "precondition: not indexed");

        new DocumentDao().restore(documentId, user.getId());
        TransactionUtil.commit();
        Assertions.assertEquals(1, handler.countIndexedDocuments(documentId));
        Assertions.assertEquals(1, handler.countIndexedDocuments(fileId));
        Assertions.assertEquals(1, search(term));
    }

    /** The storage clean-up removes the entries of what it deletes, and only those. */
    @Test
    public void theStorageCleanUpRemovesTheEntriesOfDeletedRows() throws Exception {
        String liveId = createDocument();
        String trashedId = createDocument();
        String fileId = createFile(trashedId, uniqueTerm());
        TransactionUtil.commit();
        new DocumentReindexAsyncListener().on(new DocumentReindexAsyncEvent(List.of(liveId, trashedId), true));
        Assertions.assertEquals(1, handler.countIndexedDocuments(fileId), "precondition: the file is indexed");
        new DocumentDao().delete(trashedId, user.getId());
        TransactionUtil.commit();

        CleanupStorageUtil.queueIndexCleanup();
        TransactionUtil.commit();
        Assertions.assertEquals(0, handler.countIndexedDocuments(trashedId));
        Assertions.assertEquals(0, handler.countIndexedDocuments(fileId));
        Assertions.assertEquals(1, handler.countIndexedDocuments(liveId));
    }

    /** The rebuild reads pages of 100: the document after a full page is not lost. */
    @Test
    public void aRebuildCoversMoreThanOnePage() throws Exception {
        String term = uniqueTerm();
        for (int i = 0; i < 101; i++) {
            addComment(createDocument(), term);
        }
        TransactionUtil.commit();
        new RebuildIndexAsyncListener().on(new RebuildIndexAsyncEvent());
        Assertions.assertEquals(101, search(term));
    }

    /**
     * A document and a file moved to the trash while the rebuild is between two pages shift the rows behind
     * them. The rebuild must still write every row that is active at its end.
     */
    @Test
    public void rowsRemovedDuringTheRebuildSkipNoOtherRow() throws Exception {
        String documentId = createDocument();
        for (int i = 0; i < 100; i++) {
            createDocument();
            createFile(documentId, uniqueTerm());
        }
        createFile(documentId, uniqueTerm());
        TransactionUtil.commit();

        java.lang.reflect.Field handlerField = AppContext.class.getDeclaredField("indexingHandler");
        handlerField.setAccessible(true);
        List<String> trashed = new ArrayList<>();
        handlerField.set(AppContext.getInstance(), java.lang.reflect.Proxy.newProxyInstance(
                getClass().getClassLoader(), new Class<?>[]{IndexingHandler.class}, (proxy, method, args) -> {
                    Object result = method.invoke(handler, args);
                    if (List.of("createDocuments", "createFiles").contains(method.getName())
                            && !((List<?>) args[0]).isEmpty() && trashed.size() < 2) {
                        // In the rebuild's own transaction, so the next page is read after the change
                        Object first = ((List<?>) args[0]).get(0);
                        boolean isDocument = first instanceof Document;
                        String id = isDocument ? ((Document) first).getId() : ((File) first).getId();
                        if (trashed.stream().noneMatch(entry -> entry.startsWith(isDocument ? "Document" : "File"))) {
                            setDeleteDate(isDocument ? "Document" : "File", id, new Date());
                            trashed.add((isDocument ? "Document " : "File ") + id);
                        }
                    }
                    return result;
                }));
        try {
            new RebuildIndexAsyncListener().on(new RebuildIndexAsyncEvent());
        } finally {
            handlerField.set(AppContext.getInstance(), handler);
        }
        try {
            Assertions.assertEquals(2, trashed.size(), "precondition: a document and a file were trashed");
            List<String> missing = new ArrayList<>();
            for (String entity : List.of("Document", "File")) {
                for (String id : ThreadLocalContext.get().getEntityManager().createQuery(
                        "select e.id from " + entity + " e where e.deleteDate is null", String.class).getResultList()) {
                    if (handler.countIndexedDocuments(id) != 1) {
                        missing.add(entity + " " + id);
                    }
                }
            }
            Assertions.assertEquals(List.of(), missing, "active rows missing from the rebuilt index");
        } finally {
            for (String entry : trashed) {
                setDeleteDate(entry.substring(0, entry.indexOf(' ')), entry.substring(entry.indexOf(' ') + 1), null);
            }
            TransactionUtil.commit();
        }
    }

    private static void setDeleteDate(String entity, String id, Date deleteDate) {
        ThreadLocalContext.get().getEntityManager()
                .createQuery("update " + entity + " e set e.deleteDate = :deleteDate where e.id = :id")
                .setParameter("deleteDate", deleteDate).setParameter("id", id).executeUpdate();
    }

    /** Tag names follow the title's rules; no tag and no hit are ordinary answers. */
    @Test
    public void tagNamesMatchLikeTitles() throws Exception {
        List<TagDto> tags = List.of(new TagDto().setId("1").setName("Urkunde"),
                new TagDto().setId("2").setName("Rechnung-2026"), new TagDto().setId("3").setName("Rechnung-2025"));
        for (String query : new String[]{"URKUNDE", "Urkun", "Urkumde", "\"urkunde\"", "urk*", "urkunde|xyzzy"}) {
            Assertions.assertEquals(List.of("1"), match(query, tags), query);
        }
        Assertions.assertEquals(List.of("2"), match("rechnung 2026", tags));
        Assertions.assertEquals(List.of("2"), match("rechnung -2025", tags));
        Assertions.assertEquals(List.of(), match("urkunde rechnung", tags));
        Assertions.assertEquals(List.of(), match(" ", tags));
        Assertions.assertEquals(List.of(), match("-urkunde", List.of()));
    }

    /** A synonym is one more name of its tag, and each name is matched on its own. */
    @Test
    public void synonymsMatchLikeNames() throws Exception {
        List<TagDto> tags = List.of(
                new TagDto().setId("1").setName("Rechnung").setSynonyms(List.of("Faktura", "Rechnungsbeleg")),
                new TagDto().setId("2").setName("Vertrag"));
        for (String query : new String[]{"faktura", "Faktu", "Faktuta", "\"faktura\"", "fakt*"}) {
            Assertions.assertEquals(List.of("1"), match(query, tags), query);
        }
        Assertions.assertEquals(List.of("1"), match("rechnung", tags), "two matching names, one tag");
        Assertions.assertEquals(List.of(), match("rechnung faktura", tags));
        Assertions.assertEquals(List.of("1"), match("rechnung -faktura", tags));
        // More names than tags match, and none of the tags is cut off
        Assertions.assertEquals(Set.of("1", "2"), Set.copyOf(match("rech*|fakt*|vertrag", tags)));
    }

    private static List<String> match(String query, List<TagDto> tags) throws Exception {
        return TagNameMatcher.match(new StandardAnalyzer(), query, tags);
    }

    private static String uniqueTerm() {
        return "reindex" + UUID.randomUUID().toString().replace("-", "");
    }

    private String createDocument() {
        Document document = new Document();
        document.setUserId(user.getId());
        document.setLanguage("eng");
        document.setTitle("Reindex");
        document.setCreateDate(new Date());
        return new DocumentDao().create(document, user.getId());
    }

    private String createFile(String documentId, String content) {
        File file = new File();
        file.setUserId(user.getId());
        file.setDocumentId(documentId);
        file.setVersion(0);
        file.setLatestVersion(true);
        file.setMimeType("text/plain");
        file.setContent(content);
        file.setSize(1L);
        return new FileDao().create(file, user.getId());
    }

    private void addComment(String documentId, String content) {
        Comment comment = new Comment();
        comment.setDocumentId(documentId);
        comment.setUserId(user.getId());
        comment.setContent(content);
        new CommentDao().create(comment, user.getId());
    }

    private int search(String term) throws Exception {
        PaginatedList<DocumentDto> paginatedList = PaginatedLists.create(10, 0);
        DocumentCriteria criteria = new DocumentCriteria();
        criteria.setTargetIdList(List.of("admin"));
        criteria.setFullSearch(term);
        handler.findByCriteria(paginatedList, new ArrayList<>(), criteria, new SortCriteria(3, false));
        return paginatedList.getResultCount();
    }
}
