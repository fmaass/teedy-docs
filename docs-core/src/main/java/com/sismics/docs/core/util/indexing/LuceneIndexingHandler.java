package com.sismics.docs.core.util.indexing;

import com.google.common.base.Joiner;
import com.google.common.base.Strings;
import com.google.common.collect.Lists;
import com.google.common.collect.Maps;
import com.sismics.docs.core.constant.ConfigType;
import com.sismics.docs.core.constant.PermType;
import com.sismics.docs.core.dao.CommentDao;
import com.sismics.docs.core.dao.ConfigDao;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.criteria.DocumentCriteria;
import com.sismics.docs.core.dao.criteria.TagCriteria;
import com.sismics.docs.core.dao.dto.DocumentDto;
import com.sismics.docs.core.dao.dto.TagDto;
import com.sismics.docs.core.event.RebuildIndexAsyncEvent;
import com.sismics.docs.core.model.context.AppContext;
import com.sismics.docs.core.model.jpa.Config;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.File;
import com.sismics.docs.core.util.DescriptionTextUtil;
import com.sismics.docs.core.util.DirectoryUtil;
import com.sismics.docs.core.util.SecurityUtil;
import com.sismics.docs.core.util.jpa.PaginatedList;
import com.sismics.docs.core.util.jpa.PaginatedLists;
import com.sismics.docs.core.util.jpa.QueryParam;
import com.sismics.docs.core.util.jpa.SortCriteria;
import com.sismics.util.ClasspathScanner;
import com.sismics.util.context.ThreadLocalContext;
import jakarta.persistence.EntityManager;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.standard.StandardAnalyzer;
import org.apache.lucene.document.DocumentStoredFieldVisitor;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.StringField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.CheckIndex;
import org.apache.lucene.index.ConcurrentMergeScheduler;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.index.Term;
import org.apache.lucene.search.BooleanClause;
import org.apache.lucene.search.BooleanQuery;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.Query;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.search.TermQuery;
import org.apache.lucene.search.TopDocs;
import org.apache.lucene.search.highlight.Highlighter;
import org.apache.lucene.search.highlight.QueryScorer;
import org.apache.lucene.search.highlight.SimpleHTMLEncoder;
import org.apache.lucene.search.highlight.SimpleHTMLFormatter;
import org.apache.lucene.search.spell.LuceneDictionary;
import org.apache.lucene.search.suggest.Lookup;
import org.apache.lucene.search.suggest.analyzing.FuzzySuggester;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.ByteBuffersDirectory;
import org.apache.lucene.store.NIOFSDirectory;

import org.hibernate.dialect.Dialect;
import org.hibernate.dialect.PostgreSQLDialect;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Lucene indexing handler.
 * Documents and files are indexed in Lucene, but only used for fulltext search.
 * Other search criteria are still using the database.
 *
 * @author bgamard
 */
@ClasspathScanner.Priority(100)
public class LuceneIndexingHandler implements IndexingHandler {
    /**
     * Logger.
     */
    private static final Logger log = LoggerFactory.getLogger(LuceneIndexingHandler.class);

    /**
     * Lucene directory.
     */
    private Directory directory;

    /**
     * Directory reader.
     */
    private DirectoryReader directoryReader;

    /**
     * The suggester built over {@link #suggesterReader}'s title dictionary, or null when none is
     * cached. Published and invalidated under this instance's monitor, together with the reader
     * replacement that decides its validity; never mutated once published.
     */
    private FuzzySuggester suggester;

    /**
     * The reader generation {@link #suggester} was built from. Identity, not
     * {@link DirectoryReader#getVersion()}: it is exactly the replacement event this class performs,
     * and it assumes nothing about version reuse after a directory is re-created.
     */
    private DirectoryReader suggesterReader;

    /**
     * Index writer.
     */
    private IndexWriter indexWriter;

    /**
     * The stored fields a search pass may deserialize.
     *
     * <p>{@link #IDENTIFIER_FIELDS} is what the all-hits pass needs: the document id a hit belongs to.
     * {@link #CONTENT_FIELDS} is the OCR text, deserialized only for the rows of the page actually
     * returned.
     */
    private static final Set<String> IDENTIFIER_FIELDS = Set.of("doctype", "id", "document_id");

    private static final Set<String> CONTENT_FIELDS = Set.of("content");

    /**
     * Version of what the index entries contain, kept in the user data of the Lucene commit so that it travels
     * with the index directory. Raise it whenever existing entries have to be written again to be found the
     * way new ones are: the next start then rebuilds the index once.
     */
    static final String FORMAT_VERSION = "1";

    static final String FORMAT_VERSION_KEY = "teedy.format_version";

    /**
     * Escape character for LIKE patterns built from user input. Not a backslash: its meaning in a
     * SQL string literal differs between H2 and PostgreSQL settings, while '!' is plain in both.
     */
    private static final char LIKE_ESCAPE = '!';

    /**
     * PostgreSQL's ICU root collation. lower() takes its case rules from the collation of its
     * argument, and a database created with the C locale folds only A-Z by default, so "Ü" would
     * never meet "ü". Folding under this collation gives the full Unicode rules on every such
     * database, whatever locale it was created with.
     */
    private static final String UNICODE_FOLDING_COLLATION = "und-x-icu";

    /**
     * How many of a document's best-matching files the page-bounded highlight pass may look at before
     * giving up on finding a fragment.
     *
     * <p>The top-scoring file of a document is not necessarily one that can produce a highlight: a
     * file matches on any of its indexed fields, and a short {@code filename} match outranks the term
     * buried in another file's long OCR text — which is the only one of the two that has a fragment to
     * give. So the pass walks the ranked candidates until one yields a fragment. The cap is what keeps
     * the work bounded: a page costs at most rows x this many stored-content reads, and in the common
     * case (the first candidate has the fragment) exactly one per row.
     */
    static final int HIGHLIGHT_CANDIDATE_FILES = 8;

    /**
     * Builds the stored-field visitors the search passes read through.
     *
     * <p>Package-private and replaceable (test support, like {@link #countIndexedDocuments(String)}):
     * a test substitutes a visitor that counts - or blocks on - the deserialization of a given field,
     * which is the only way to observe that the expensive stored {@code content} is read once per
     * PAGE ROW rather than once per hit.
     */
    StoredFieldVisitorFactory storedFieldVisitorFactory = DocumentStoredFieldVisitor::new;

    @FunctionalInterface
    interface StoredFieldVisitorFactory {
        DocumentStoredFieldVisitor create(Set<String> fields);
    }

    @Override
    public boolean accept() {
        // Embedded Lucene can always start
        return true;
    }

    @Override
    public void startUp() throws Exception {
        // Set when the corrupt-index recovery below already scheduled a full rebuild, so the absent-index
        // reconciliation stands down: it would post the very same work. The guard is load-bearing rather
        // than cosmetic — the event bus is ASYNCHRONOUS in production, so the recovery rebuild has not run
        // yet when the reconciliation check executes; the freshly re-created index it observes is
        // legitimately empty and would schedule a second, redundant full rebuild (#208).
        boolean recoveryRebuildScheduled = false;

        try {
            initLucene();
        } catch (Exception e) {
            // An error occurred initializing Lucene, the index is out of date or broken, delete everything
            log.info("Unable to initialize Lucene, cleaning up the index: " + e.getMessage());

            // Release the lock before deleting — initLucene may have partially succeeded
            if (indexWriter != null) {
                try { indexWriter.close(); } catch (Exception ignored) {}
                indexWriter = null;
            }
            if (directory != null) {
                try { directory.close(); } catch (Exception ignored) {}
                directory = null;
            }

            Path luceneDirectory = DirectoryUtil.getLuceneDirectory();
            Files.walk(luceneDirectory)
                    .sorted(Comparator.reverseOrder())
                    .map(Path::toFile)
                    .forEach(java.io.File::delete);

            // Re-initialize and schedule a full reindex
            initLucene();
            RebuildIndexAsyncEvent rebuildIndexAsyncEvent = new RebuildIndexAsyncEvent();
            AppContext.getInstance().getAsyncEventBus().post(rebuildIndexAsyncEvent);
            recoveryRebuildScheduled = true;
        }

        // The index opened cleanly but may have been written by a version that indexed less. Or it may still be
        // EMPTY while the database holds documents — the index directory was lost or never restored with the
        // data volume, or the instance runs a RAM index, which starts empty after every restart. Nothing
        // rebuilt it automatically, so search silently returned nothing until an administrator noticed and
        // ran POST /app/batch/reindex (#208).
        //
        // Deliberately OUTSIDE the try above: a failure of the count / index read / post below is NOT index
        // corruption, and letting it reach that catch would run the recovery path and DELETE a healthy index.
        if (!recoveryRebuildScheduled) {
            reconcileAbsentIndex();
        }
    }

    /**
     * Schedules a full index rebuild when the database holds documents while the index is empty (#208) or does
     * not carry the current {@link #FORMAT_VERSION}. An empty index for an empty database is current by
     * definition and is marked as such, so documents added later do not make the next start rebuild it.
     *
     * <p>This reconciles PRESENCE and FORMAT of the index as a whole, once per boot — not per file or per
     * content: the index stays a derived, rebuildable store whose per-file completion is owned by the durable
     * marker of ADR-0019, which this deliberately does not touch.</p>
     *
     * <p>Runs on the startup thread inside the caller's transactional context, so the document count is read
     * through the enclosing transaction. Every failure is caught and logged: the reconciliation is a
     * convenience over the manual reindex and must never abort a boot — nor be mistaken for the index
     * corruption that {@link #startUp()}'s recovery path handles by deleting the index.</p>
     *
     * <p>Package-private (like {@link #countIndexedDocuments(String)}) so a test can exercise the
     * "index still holds the corpus, schedule nothing" branch against a genuinely populated index.</p>
     */
    void reconcileAbsentIndex() {
        try {
            long documentCount = new DocumentDao().getDocumentCount();
            String formatVersion = readFormatVersion();
            boolean outdated = !FORMAT_VERSION.equals(formatVersion);
            if (documentCount > 0 && outdated) {
                log.info("The search index has format version {} instead of {}, or is empty, while the database" +
                        " holds {} document(s): scheduling an automatic rebuild", formatVersion, FORMAT_VERSION,
                        documentCount);
                AppContext.getInstance().getAsyncEventBus().post(new RebuildIndexAsyncEvent());
                return;
            }
            if (documentCount == 0 && !outdated) {
                return;
            }

            // A near-real-time reader opened ON THE WRITER. The cached directory-backed reader
            // (acquireDirectoryReader) cannot be used here: a brand-new index has no committed segment yet, so
            // it would return null and leave "empty" indistinguishable from "unreadable".
            int indexedCount;
            try (DirectoryReader reader = DirectoryReader.open(indexWriter)) {
                indexedCount = reader.numDocs();
            }
            if (indexedCount > 0) {
                return;
            }
            if (documentCount == 0) {
                // A fresh install must not schedule a rebuild of an empty corpus.
                markIndexComplete();
                return;
            }

            log.info("The search index is empty while the database holds {} document(s): scheduling an" +
                    " automatic rebuild, so search is not silently empty until an administrator triggers" +
                    " a reindex", documentCount);
            AppContext.getInstance().getAsyncEventBus().post(new RebuildIndexAsyncEvent());
        } catch (Exception e) {
            log.error("Unable to check whether the search index needs to be rebuilt; startup continues" +
                    " without the automatic reconciliation (POST /app/batch/reindex rebuilds it manually)", e);
        }
    }

    private void initLucene() throws Exception {
        ConfigDao configDao = new ConfigDao();
        Config luceneStorageConfig = configDao.getById(ConfigType.LUCENE_DIRECTORY_STORAGE);
        String luceneStorage = luceneStorageConfig == null ? null : luceneStorageConfig.getValue();

        // RAM directory storage by default
        if (luceneStorage == null || luceneStorage.equals("RAM")) {
            directory = new ByteBuffersDirectory();
            log.info("Using RAM Lucene storage");
        } else if (luceneStorage.equals("FILE")) {
            Path luceneDirectory = DirectoryUtil.getLuceneDirectory();
            log.info("Using file Lucene storage: {}", luceneDirectory);
            directory = new NIOFSDirectory(luceneDirectory);
        }

        // Check index version and health, and rebuild it if necessary. This runs BEFORE the index writer is
        // opened, and the order is load-bearing: CheckIndex takes the directory's WRITE LOCK in its
        // constructor (CheckIndex(Directory) delegates to Directory.obtainLock). Validating after the writer
        // existed therefore made every boot over an existing index fail with "Lock held by this virtual
        // machine" — a failure startUp() then classified as corruption, so a perfectly healthy index was
        // deleted and fully rebuilt on EVERY restart, and the health check never actually ran (#222).
        // try-with-resources releases the lock again before the writer below claims it.
        if (DirectoryReader.indexExists(directory)) {
            log.info("Checking index health and version");
            try (CheckIndex checkIndex = new CheckIndex(directory)) {
                CheckIndex.Status status = checkIndex.checkIndex();
                if (!status.clean) {
                    throw new Exception("Index is dirty");
                }
            }
        }

        // Create an index writer
        IndexWriterConfig config = new IndexWriterConfig(new StandardAnalyzer());
        config.setCommitOnClose(true);
        config.setMergeScheduler(new ConcurrentMergeScheduler());
        indexWriter = new IndexWriter(directory, config);
    }

    @Override
    public void shutDown() {
        if (directoryReader != null) {
            try {
                directoryReader.close();
            } catch (IOException e) {
                log.error("Error closing the index reader", e);
            }
        }
        if (indexWriter != null) {
            try {
                indexWriter.close();
            } catch (IOException e) {
                log.error("Error closing the index writer, index may be corrupt", e);
            }
        }
        if (directory != null) {
            try {
                directory.close();
            } catch (IOException e) {
                log.error("Error closing Lucene index", e);
            }
        }
    }

    /**
     * The format version the index carries.
     *
     * @return Version, or null if the index has none
     */
    private String readFormatVersion() {
        Iterable<Map.Entry<String, String>> commitData = indexWriter.getLiveCommitData();
        if (commitData != null) {
            for (Map.Entry<String, String> entry : commitData) {
                if (FORMAT_VERSION_KEY.equals(entry.getKey())) {
                    return entry.getValue();
                }
            }
        }
        return null;
    }

    @Override
    public boolean clearIndex() {
        return handle(indexWriter -> {
            // The version goes first and in the same commit: whatever happens to the rest of the rebuild, an
            // index that is not complete never claims to be.
            indexWriter.setLiveCommitData(Map.<String, String>of().entrySet());
            indexWriter.deleteAll();
        });
    }

    @Override
    public boolean markIndexComplete() {
        return handle(indexWriter ->
                indexWriter.setLiveCommitData(Map.of(FORMAT_VERSION_KEY, FORMAT_VERSION).entrySet()));
    }

    @Override
    public boolean createDocuments(List<Document> documentList) {
        // Keyed writes, here and below: a rebuild runs while users work, so an entry may already be there.
        return handle(indexWriter -> {
            Map<String, List<String>> commentMap = new CommentDao().getContentsByDocumentIds(
                    documentList.stream().map(Document::getId).toList());
            for (Document document : documentList) {
                indexWriter.updateDocument(new Term("id", document.getId()),
                        getDocumentFromDocument(document, commentMap.getOrDefault(document.getId(), List.of())));
            }
        });
    }

    @Override
    public boolean createFiles(List<File> fileList) {
        return handle(indexWriter -> {
            for (File file : fileList) {
                org.apache.lucene.document.Document luceneDocument = getDocumentFromFile(file);
                indexWriter.updateDocument(new Term("id", file.getId()), luceneDocument);
            }
        });
    }

    @Override
    public void createDocument(final Document document) {
        // The creation event can be delivered twice, or after an event for the first comment.
        updateDocument(document);
    }

    @Override
    public boolean createFile(final File file) {
        return handle(indexWriter -> {
            org.apache.lucene.document.Document luceneDocument = getDocumentFromFile(file);
            indexWriter.addDocument(luceneDocument);
        });
    }

    @Override
    public boolean updateFile(final File file) {
        return handle(indexWriter -> {
            org.apache.lucene.document.Document luceneDocument = getDocumentFromFile(file);
            indexWriter.updateDocument(new Term("id", file.getId()), luceneDocument);
        });
    }

    @Override
    public void updateDocument(final Document document) {
        createDocuments(List.of(document));
    }

    @Override
    public void deleteDocument(final String id) {
        deleteDocuments(List.of(id));
    }

    @Override
    public void deleteDocuments(final Collection<String> ids) {
        handle(indexWriter -> indexWriter.deleteDocuments(
                ids.stream().map(id -> new Term("id", id)).toArray(Term[]::new)));
    }

    /**
     * Count the index entries carrying a given id. Test support (#159): a keyed {@link #updateFile} write
     * leaves exactly one entry however many times it runs, whereas an append-only {@link #createFile} would
     * accumulate one per call — this lets a test prove the processing pipeline's keyed write converges to a
     * single doc rather than duplicating on a live-index / replay race.
     *
     * @param id File or document id
     * @return the number of index entries with that id
     */
    int countIndexedDocuments(String id) {
        DirectoryReader reader = acquireDirectoryReader();
        if (reader == null) {
            return 0;
        }
        try {
            return new IndexSearcher(reader).count(new TermQuery(new Term("id", id)));
        } catch (IOException e) {
            throw new IllegalStateException("Unable to count indexed documents for id " + id, e);
        } finally {
            try {
                reader.decRef();
            } catch (IOException e) {
                log.error("Error releasing the directory reader", e);
            }
        }
    }

    @Override
    public void createAcl(String sourceId, PermType perm, String targetId) {
        // Lucene does not index ACLs
    }

    @Override
    public void deleteAcl(String sourceId, PermType perm, String targetId) {
        // Lucene does not index ACLs
    }

    @Override
    public void findByCriteria(PaginatedList<DocumentDto> paginatedList, List<String> suggestionList, DocumentCriteria criteria, SortCriteria sortCriteria) throws Exception {
        Map<String, Object> parameterMap = new HashMap<>();
        List<String> criteriaList = new ArrayList<>();
        boolean hasText = !Strings.isNullOrEmpty(criteria.getSimpleSearch()) || !Strings.isNullOrEmpty(criteria.getFullSearch());
        boolean byRelevance = hasText && sortCriteria == null;

        boolean trashQuery = Boolean.TRUE.equals(criteria.getDeleted());

        // Tracks whether any emitted SQL fragment references the :targetIdList parameter. Both the
        // route-step join (below) and the ACL joins (when the ACL check is not skipped) reference it;
        // the parameter is bound iff at least one of them did. Binding it when no fragment references
        // it raised an UnknownParameterException on admin/skip-ACL searches (the retirement's bug),
        // and NOT binding it when a fragment does reference it would fail on non-admin searches.
        boolean targetIdListReferenced = false;

        StringBuilder sb = new StringBuilder("select distinct d.DOC_ID_C c0, d.DOC_TITLE_C c1, d.DOC_DESCRIPTION_C c2, d.DOC_CREATEDATE_D c3, d.DOC_LANGUAGE_C c4, d.DOC_IDFILE_C, ");
        // Main file's baked rotation, so the list thumbnail can cache-bust to the oriented raster.
        sb.append(" (select f.FIL_ROTATION_N from T_FILE f where f.FIL_ID_C = d.DOC_IDFILE_C) fileRotation, ");
        sb.append(" s.count c5, ");
        sb.append(" rs2.RTP_ID_C c7, rs2.RTP_NAME_C, d.DOC_UPDATEDATE_D c8, d.DOC_DELETEDATE_D c9 ");
        if (byRelevance) {
            // PostgreSQL requires the DISTINCT projection to include every ordering key.
            sb.append(", coalesce(hits.score, 0) hitScore ");
        }
        sb.append(" from T_DOCUMENT d ");
        SearchResult searchResult = null;
        if (hasText) {
            searchResult = search(criteria.getSimpleSearch(), criteria.getFullSearch());
            String textCriteria;
            if (byRelevance) {
                // Parallel arrays keep the SQL and bind count fixed even for thousands of hits. A left join: a
                // document found only through one of its tags has no score and ranks after every scored hit.
                sb.append(" left join unnest(cast(:hitIds as varchar array), cast(:hitScores as real array)) "
                        + "as hits(document_id, score) on hits.document_id = d.DOC_ID_C ");
                parameterMap.put("hitIds", searchResult.getDocumentIds().toArray(String[]::new));
                parameterMap.put("hitScores", searchResult.scores.values().toArray(Float[]::new));
                textCriteria = "hits.document_id is not null";
            } else if (searchResult.getDocumentIds().isEmpty()) {
                textCriteria = "1 = 0";
            } else {
                textCriteria = "d.DOC_ID_C in :documentIdList";
                parameterMap.put("documentIdList", searchResult.getDocumentIds());
            }

            // A tag name or synonym is one more field of the document, but one the caller may not be allowed to see:
            // only the tags the caller can read take part. They select documents and never add to a score, so no
            // tag can move a document up the ranking.
            List<TagDto> readableTagList = new TagDao().findByCriteria(
                    new TagCriteria().setTargetIdList(criteria.getTargetIdList()), null);
            List<String> matchedTagIdList = TagNameMatcher.match(new StandardAnalyzer(),
                    toSearchQuery(criteria.getSimpleSearch(), criteria.getFullSearch()), readableTagList);
            if (!matchedTagIdList.isEmpty()) {
                textCriteria = "(" + textCriteria + " or d.DOC_ID_C in (select dtm.DOT_IDDOCUMENT_C"
                        + " from T_DOCUMENT_TAG dtm where dtm.DOT_IDTAG_C in (:matchedTagIdList)"
                        + " and dtm.DOT_DELETEDATE_D is null))";
                parameterMap.put("matchedTagIdList", matchedTagIdList);
            }
            criteriaList.add(textCriteria);

            String suggestionQuery = !Strings.isNullOrEmpty(criteria.getFullSearch())
                    ? criteria.getFullSearch() : criteria.getSimpleSearch();
            suggestSearchTerms(suggestionQuery, suggestionList);
        }
        sb.append(" left join (SELECT count(s.SHA_ID_C) count, ac.ACL_SOURCEID_C " +
                "   FROM T_SHARE s, T_ACL ac " +
                "   WHERE ac.ACL_TARGETID_C = s.SHA_ID_C AND ac.ACL_DELETEDATE_D IS NULL AND " +
                "         s.SHA_DELETEDATE_D IS NULL group by ac.ACL_SOURCEID_C) s on s.ACL_SOURCEID_C = d.DOC_ID_C ");
        // Route-step join: pick the current (min-order) OPEN step of each ACTIVE route targeting one
        // of :targetIdList, exposed per document. The route must be ACTIVE (RTE_STATUS_C = 'ACTIVE'):
        // a terminal route (REJECTED/CANCELLED/DONE) exposes no current step even if an open step row
        // survives — consistent with RouteStepDao's current-step query.
        //
        // This join is emitted UNCONDITIONALLY (unlike the ACL joins below): the active_route and
        // current_step_name columns it feeds are part of EVERY list result (the workflow indicator is
        // always rendered), so rs2 must always be joined. It therefore ALWAYS references :targetIdList,
        // which is why the bind of :targetIdList (guarded by targetIdListReferenced) is always safe —
        // there is no path that binds an unreferenced parameter. Do NOT make this join conditional:
        // that would drop active_route from the output. The targetIdListReferenced flag remains as
        // belt-and-suspenders for the ACL branch and any future conditional change to either branch.
        sb.append(" left join (select rs.*, rs3.idDocument " +
                "from T_ROUTE_STEP rs " +
                "join (select r.RTE_IDDOCUMENT_C idDocument, rs.RTP_IDROUTE_C idRoute, min(rs.RTP_ORDER_N) minOrder from T_ROUTE_STEP rs join T_ROUTE r on r.RTE_ID_C = rs.RTP_IDROUTE_C and r.RTE_DELETEDATE_D is null and r.RTE_STATUS_C = 'ACTIVE' where rs.RTP_DELETEDATE_D is null and rs.RTP_ENDDATE_D is null group by rs.RTP_IDROUTE_C, r.RTE_IDDOCUMENT_C) rs3 on rs.RTP_IDROUTE_C = rs3.idRoute and rs.RTP_ORDER_N = rs3.minOrder " +
                "where rs.RTP_IDTARGET_C in (:targetIdList)) rs2 on rs2.idDocument = d.DOC_ID_C ");
        targetIdListReferenced = true;

        // Add search criterias
        if (!SecurityUtil.skipAclCheck(criteria.getTargetIdList())) {
            // Read permission is enough for searching
            sb.append(" left join T_ACL a on a.ACL_TARGETID_C in (:targetIdList) and a.ACL_SOURCEID_C = d.DOC_ID_C and a.ACL_PERM_C = 'READ' and a.ACL_DELETEDATE_D is null ");
            sb.append(" left join T_DOCUMENT_TAG dta on dta.DOT_IDDOCUMENT_C = d.DOC_ID_C and dta.DOT_DELETEDATE_D is null ");
            sb.append(" left join T_ACL a2 on a2.ACL_TARGETID_C in (:targetIdList) and a2.ACL_SOURCEID_C = dta.DOT_IDTAG_C and a2.ACL_PERM_C = 'READ' and a2.ACL_DELETEDATE_D is null ");
            criteriaList.add("(a.ACL_ID_C is not null or a2.ACL_ID_C is not null)");
            targetIdListReferenced = true;
        }
        if (targetIdListReferenced) {
            parameterMap.put("targetIdList", criteria.getTargetIdList());
        }
        if (criteria.getCreateDateMin() != null) {
            criteriaList.add("d.DOC_CREATEDATE_D >= :createDateMin");
            parameterMap.put("createDateMin", criteria.getCreateDateMin());
        }
        if (criteria.getCreateDateMax() != null) {
            criteriaList.add("d.DOC_CREATEDATE_D <= :createDateMax");
            parameterMap.put("createDateMax", criteria.getCreateDateMax());
        }
        if (criteria.getUpdateDateMin() != null) {
            criteriaList.add("d.DOC_UPDATEDATE_D >= :updateDateMin");
            parameterMap.put("updateDateMin", criteria.getUpdateDateMin());
        }
        if (criteria.getUpdateDateMax() != null) {
            criteriaList.add("d.DOC_UPDATEDATE_D <= :updateDateMax");
            parameterMap.put("updateDateMax", criteria.getUpdateDateMax());
        }
        // Each title term must appear somewhere in the title, ignoring case, and all terms must
        // match: the same narrowing repeated tag: terms give. The term is taken literally, so
        // "100%" or "a_b" never turn into wildcards.
        if (!criteria.getTitleList().isEmpty()) {
            String collation = hasUnicodeCaseFoldingCollation() ? " collate \"" + UNICODE_FOLDING_COLLATION + "\"" : "";
            int titleIndex = 0;
            for (String title : criteria.getTitleList()) {
                String parameterName = "title" + titleIndex++;
                criteriaList.add("lower(d.DOC_TITLE_C" + collation + ") like lower(:" + parameterName + collation
                        + ") escape '" + LIKE_ESCAPE + "'");
                parameterMap.put(parameterName, "%" + escapeLike(title) + "%");
            }
        }
        if (!criteria.getTagIdList().isEmpty()) {
            boolean orMode = "or".equalsIgnoreCase(criteria.getTagMode());
            int index = 0;
            List<String> allTagCriteria = orMode ? Lists.newArrayList() : null;
            for (List<String> tagIdList : criteria.getTagIdList()) {
                List<String> tagCriteriaList = Lists.newArrayList();
                for (String tagId : tagIdList) {
                    // Locale.ROOT: the index becomes a SQL alias and a named parameter, and the bind
                    // below spells that parameter with ASCII concatenation. A default-locale format
                    // renders non-ASCII digits on ar/fa/… hosts, so the emitted :tagId<n> would never
                    // match the bound "tagId" + index and the query would fail to bind.
                    sb.append(String.format(Locale.ROOT, "left join T_DOCUMENT_TAG dt%d on dt%d.DOT_IDDOCUMENT_C = d.DOC_ID_C and dt%d.DOT_IDTAG_C = :tagId%d and dt%d.DOT_DELETEDATE_D is null ", index, index, index, index, index));
                    parameterMap.put("tagId" + index, tagId);
                    tagCriteriaList.add(String.format(Locale.ROOT, "dt%d.DOT_ID_C is not null", index));
                    index++;
                }
                if (orMode) {
                    allTagCriteria.addAll(tagCriteriaList);
                } else {
                    criteriaList.add("(" + Joiner.on(" OR ").join(tagCriteriaList) + ")");
                }
            }
            if (orMode && !allTagCriteria.isEmpty()) {
                criteriaList.add("(" + Joiner.on(" OR ").join(allTagCriteria) + ")");
            }
        }
        if (!criteria.getExcludedTagIdList().isEmpty()) {
            int index = 0;
            for (List<String> tagIdList : criteria.getExcludedTagIdList()) {
                List<String> tagCriteriaList = Lists.newArrayList();
                for (String tagId : tagIdList) {
                    // Locale.ROOT, for the same reason as the included-tag join above.
                    sb.append(String.format(Locale.ROOT, "left join T_DOCUMENT_TAG dtex%d on dtex%d.DOT_IDDOCUMENT_C = d.DOC_ID_C and dtex%d.DOT_IDTAG_C = :tagIdEx%d and dtex%d.DOT_DELETEDATE_D is null ", index, index, index, index, index));
                    parameterMap.put("tagIdEx" + index, tagId);
                    tagCriteriaList.add(String.format(Locale.ROOT, "dtex%d.DOT_ID_C is null", index));
                    index++;
                }
                criteriaList.add("(" + Joiner.on(" AND ").join(tagCriteriaList) + ")");
            }
        }
        if (criteria.getShared() != null && criteria.getShared()) {
            criteriaList.add("s.count > 0");
        }
        if (criteria.getMimeType() != null) {
            sb.append("left join T_FILE f0 on f0.FIL_IDDOC_C = d.DOC_ID_C and f0.FIL_MIMETYPE_C = :mimeType and f0.FIL_DELETEDATE_D is null");
            parameterMap.put("mimeType", criteria.getMimeType());
            criteriaList.add("f0.FIL_ID_C is not null");
        }
        if (criteria.getLanguage() != null) {
            criteriaList.add("d.DOC_LANGUAGE_C = :language");
            parameterMap.put("language", criteria.getLanguage());
        }
        if (criteria.getCreatorId() != null) {
            criteriaList.add("d.DOC_IDUSER_C = :creatorId");
            parameterMap.put("creatorId", criteria.getCreatorId());
        }
        if (criteria.getActiveRoute() != null && criteria.getActiveRoute()) {
            criteriaList.add("rs2.RTP_ID_C is not null");
        }
        if (criteria.getFavoriteUserId() != null) {
            // Inner join to T_FAVORITE restricts the result to documents the given user has
            // favorited. Plain inner join (H2 + PostgreSQL portable); the (user, document) pair
            // is unique so it never multiplies rows. The ACL join above still gates readability,
            // so a favorite of a document the user can no longer read is filtered out here too.
            sb.append("join T_FAVORITE fav on fav.FAV_IDDOCUMENT_C = d.DOC_ID_C and fav.FAV_IDUSER_C = :favoriteUserId ");
            parameterMap.put("favoriteUserId", criteria.getFavoriteUserId());
        }

        criteriaList.add(trashQuery ? "d.DOC_DELETEDATE_D is not null" : "d.DOC_DELETEDATE_D is null");

        sb.append(" where ");
        sb.append(Joiner.on(" and ").join(criteriaList));

        if (sortCriteria == null) {
            sb.append(byRelevance ? " order by hitScore desc, " : " order by ");
            sb.append("c3 desc, c0 asc");
        }

        // Perform the search
        QueryParam queryParam = new QueryParam(sb.toString(), parameterMap);
        List<Object[]> l = PaginatedLists.executePaginatedQuery(paginatedList, queryParam, sortCriteria);

        // Highlight the rows of THIS page, and only them. Pass 1 above had to visit every hit, because
        // the complete id set is what the ACL filter and the pagination in SQL work on — but a
        // highlight can only ever be shown for a row that is actually returned, and producing one
        // deserializes a file's entire stored OCR text and runs the highlighter over it. The reader is
        // acquired again here: nothing belonging to pass 1's reader — least of all a Lucene doc
        // number, which means a different document after a merge — may survive the SQL phase between.
        Map<String, String> highlightMap = Map.of();
        if (searchResult != null) {
            List<String> pageDocumentIds = new ArrayList<>(l.size());
            for (Object[] o : l) {
                pageDocumentIds.add((String) o[0]);
            }
            highlightMap = highlightPage(searchResult.getQuery(), pageDocumentIds);
        }

        // Assemble results
        List<DocumentDto> documentDtoList = new ArrayList<>();
        for (Object[] o : l) {
            int i = 0;
            DocumentDto documentDto = new DocumentDto();
            documentDto.setId((String) o[i++]);
            documentDto.setTitle((String) o[i++]);
            documentDto.setDescription((String) o[i++]);
            documentDto.setCreateTimestamp(((Timestamp) o[i++]).getTime());
            documentDto.setLanguage((String) o[i++]);
            documentDto.setFileId((String) o[i++]);
            Number fileRotation = (Number) o[i++];
            documentDto.setFileRotation(fileRotation == null ? 0 : fileRotation.intValue());
            Number shareCount = (Number) o[i++];
            documentDto.setShared(shareCount != null && shareCount.intValue() > 0);
            documentDto.setActiveRoute(o[i++] != null);
            documentDto.setCurrentStepName((String) o[i++]);
            documentDto.setUpdateTimestamp(((Timestamp) o[i++]).getTime());
            Timestamp deleteTs = (Timestamp) o[i];
            if (deleteTs != null) {
                documentDto.setDeleteTimestamp(deleteTs.getTime());
            }
            documentDto.setHighlight(highlightMap.get(documentDto.getId()));
            documentDtoList.add(documentDto);
        }

        paginatedList.setResultList(documentDtoList);
    }

    /**
     * Suggest search terms according to the user query.
     *
     * @param search User search query
     * @param suggestionList Suggestion of search query (updated by side effects)
     * @throws Exception e
     */
    private void suggestSearchTerms(String search, List<String> suggestionList) throws Exception {
        if (Strings.isNullOrEmpty(search)) {
            return;
        }
        DirectoryReader directoryReader = acquireDirectoryReader();
        if (directoryReader == null) {
            return;
        }
        try {
            FuzzySuggester currentSuggester = acquireSuggester(directoryReader);
            int lastIndex = search.lastIndexOf(' ');
            String suggestQuery = search.substring(Math.max(lastIndex, 0));
            List<Lookup.LookupResult> lookupResultList = currentSuggester.lookup(suggestQuery, false, 10);
            for (Lookup.LookupResult lookupResult : lookupResultList) {
                suggestionList.add(lookupResult.key.toString());
            }
        } finally {
            directoryReader.decRef();
        }
    }

    /**
     * The suggester over the given reader's title dictionary, from the cache when that reader is
     * still the current generation.
     *
     * <p>Building a {@link FuzzySuggester} walks the WHOLE title dictionary and compiles a finite
     * state transducer. Doing it per request was repeated work by construction, since the result can
     * only change when the index does (#290). The build itself runs OUTSIDE the monitor — it is the
     * expensive part and must not stall writers or other searches — and only the check-and-publish
     * runs under it, the SAME monitor that replaces the reader. That is what stops a suggester built
     * over a superseded generation from being published after the replacement invalidated the cache:
     * the loser of that race returns its own instance, which is correct for its own lookup, rather
     * than poisoning the cache.
     *
     * <p>Only a fully built instance is ever published, and it is never mutated afterwards, so the
     * lookups themselves need no lock: each one allocates its own scratch state over the shared,
     * safely published transducer.
     *
     * @param directoryReader The leased reader to build from
     * @return the suggester to look up in
     * @throws IOException e
     */
    private FuzzySuggester acquireSuggester(DirectoryReader directoryReader) throws IOException {
        synchronized (this) {
            if (suggester != null && suggesterReader == directoryReader) {
                return suggester;
            }
        }

        FuzzySuggester built = new FuzzySuggester(directory, "", new StandardAnalyzer());
        built.build(new LuceneDictionary(directoryReader, "title"));

        synchronized (this) {
            if (suggester != null && suggesterReader == directoryReader) {
                // Another thread built this same generation first: keep a single instance.
                return suggester;
            }
            if (this.directoryReader == directoryReader) {
                suggester = built;
                suggesterReader = directoryReader;
            }
        }
        return built;
    }

    /**
     * Pass 1 of a fulltext search: EVERY matching application document id, and the query that found
     * them.
     *
     * <p>The id set has to be complete — the ACL filter, every other search criterion and the
     * pagination live in SQL, so an id dropped here is a row the user can never reach. What this pass
     * must NOT do is the expensive per-hit work: it reads only the stored identifier fields through a
     * restricted visitor, never the stored OCR {@code content}, and it highlights nothing. Both are
     * bounded to the returned page by {@link #highlightPage(Query, Collection)} afterwards.
     *
     * <p>Package-private so a test can drive the pass on its own and observe what it reads.
     *
     * @param simpleSearchQuery Search query on metadatas
     * @param fullSearchQuery Search query on all fields
     * @return the query and the complete set of matching document IDs
     * @throws Exception e
     */
    SearchResult search(String simpleSearchQuery, String fullSearchQuery) throws Exception {
        // The fulltext query searches in all fields
        String searchQuery = toSearchQuery(simpleSearchQuery, fullSearchQuery);

        // Build search query
        Analyzer analyzer = new StandardAnalyzer();

        // Search on documents and files.
        // Free-text fields go through the forgiving query builder (#53): a bare partial term finds
        // a longer compound token and small typos are tolerated, while any operator-bearing query
        // (| + " * ~ ( ) \, or a '-' in negation position) is routed unchanged through
        // SimpleQueryParser to preserve OR/NOT/precedence/phrase/explicit-wildcard/fuzzy/escape.
        // No index-time / analyzer change.
        String contentQuery = Strings.isNullOrEmpty(fullSearchQuery) ? searchQuery : fullSearchQuery;
        BooleanQuery query = new BooleanQuery.Builder()
                .add(LuceneSearchQueryBuilder.build(analyzer, "title", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "description", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "subject", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "identifier", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "publisher", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "format", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "source", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "type", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "coverage", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "rights", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "comment", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "filename", searchQuery), BooleanClause.Occur.SHOULD)
                .add(LuceneSearchQueryBuilder.build(analyzer, "content", contentQuery), BooleanClause.Occur.SHOULD)
                .build();

        // Search
        Map<String, Float> scores = new LinkedHashMap<>();
        DirectoryReader directoryReader = acquireDirectoryReader();
        if (directoryReader == null) {
            // The directory reader is not yet initialized (probably because there is nothing indexed)
            return new SearchResult(query, scores);
        }
        try {
            IndexSearcher searcher = new IndexSearcher(directoryReader);
            TopDocs topDocs = searcher.search(query, Integer.MAX_VALUE);
            StoredFields storedFields = searcher.storedFields();

            // Extract document IDs. The ids are only recoverable from the stored fields, so the hit's
            // stored document still has to be read — but through a visitor restricted to the three
            // identifier fields, which is what keeps the stored OCR content out of this loop.
            for (ScoreDoc doc : topDocs.scoreDocs) {
                DocumentStoredFieldVisitor visitor = storedFieldVisitorFactory.create(IDENTIFIER_FIELDS);
                storedFields.document(doc.doc, visitor);
                org.apache.lucene.document.Document document = visitor.getDocument();
                String type = document.get("doctype");
                String documentId = null;
                if ("document".equals(type)) {
                    documentId = document.get("id");
                } else if ("file".equals(type)) {
                    documentId = document.get("document_id");
                }

                if (documentId != null) {
                    // TopDocs is best first, so later files cannot increase this document's score.
                    scores.putIfAbsent(documentId, doc.score);
                }
            }
        } finally {
            directoryReader.decRef();
        }

        return new SearchResult(query, scores);
    }

    /**
     * The text query for every field but the file content.
     *
     * @param simpleSearchQuery Search query on metadatas
     * @param fullSearchQuery Search query on all fields
     * @return Combined query
     */
    private static String toSearchQuery(String simpleSearchQuery, String fullSearchQuery) {
        return Strings.nullToEmpty(simpleSearchQuery) + " " + Strings.nullToEmpty(fullSearchQuery);
    }

    /**
     * Pass 2 of a fulltext search: the highlight of each document on the RETURNED PAGE.
     *
     * <p>Per document one bounded question — the best-matching FILES of that document under the same
     * query, capped at {@link #HIGHLIGHT_CANDIDATE_FILES} — of which the first that yields a fragment
     * wins, so a page row costs one stored OCR read in the common case and never more than the cap,
     * instead of one per hit in the whole corpus. Filtering by {@code document_id} alone would answer
     * a different question and return an arbitrary file of the document; it is the original query that
     * decides which files the user's search actually matched. A document whose match was metadata only
     * has no matching file and therefore no highlight, exactly as before.
     *
     * <p>The reader is acquired fresh: this runs after the SQL phase, so pass 1's reader may already
     * have been replaced, and a Lucene doc number from it would by then denote a different document.
     *
     * <p>Package-private so a test can drive the pass on its own.
     *
     * @param originalQuery The query pass 1 ran
     * @param documentIds The application document ids of the returned page
     * @return document id to highlight fragment, absent where there is no fragment
     * @throws Exception e
     */
    Map<String, String> highlightPage(Query originalQuery, Collection<String> documentIds) throws Exception {
        Map<String, String> highlightMap = Maps.newHashMap();
        if (documentIds.isEmpty()) {
            return highlightMap;
        }
        DirectoryReader directoryReader = acquireDirectoryReader();
        if (directoryReader == null) {
            return highlightMap;
        }
        try {
            Analyzer analyzer = new StandardAnalyzer();
            IndexSearcher searcher = new IndexSearcher(directoryReader);
            // Rewrite ONCE for this reader and reuse it for every row: the prefix and fuzzy arms
            // expand against the term dictionary, and that expansion must not be repeated per row.
            Query rewrittenQuery = searcher.rewrite(originalQuery);
            // The highlighter scores against the ORIGINAL query: its term extractor understands the
            // shape the query builder produced, and handing it a rewritten form would quietly change
            // which terms end up marked.
            SimpleHTMLFormatter simpleHTMLFormatter = new SimpleHTMLFormatter("<strong>", "</strong>");
            SimpleHTMLEncoder simpleHTMLEncoder = new SimpleHTMLEncoder();
            Highlighter highlighter = new Highlighter(simpleHTMLFormatter, simpleHTMLEncoder,
                    new QueryScorer(originalQuery));
            StoredFields storedFields = searcher.storedFields();

            for (String documentId : documentIds) {
                Query fileQuery = new BooleanQuery.Builder()
                        .add(rewrittenQuery, BooleanClause.Occur.MUST)
                        .add(new TermQuery(new Term("document_id", documentId)), BooleanClause.Occur.FILTER)
                        .build();
                // The document's best files in score order, capped. Not just the top one: it may have
                // matched on its filename and have nothing to highlight, while a lower-ranked file of
                // the same document carries the term in its OCR text.
                TopDocs topDocs = searcher.search(fileQuery, HIGHLIGHT_CANDIDATE_FILES);
                for (ScoreDoc scoreDoc : topDocs.scoreDocs) {
                    DocumentStoredFieldVisitor visitor = storedFieldVisitorFactory.create(CONTENT_FIELDS);
                    storedFields.document(scoreDoc.doc, visitor);
                    String content = visitor.getDocument().get("content");
                    if (content == null) {
                        continue;
                    }
                    String highlight = highlighter.getBestFragment(analyzer, "content", content);
                    if (highlight != null) {
                        // The best-ranked file that actually has a fragment wins, and the walk stops:
                        // the common case reads exactly one stored content per page row.
                        highlightMap.put(documentId, highlight);
                        break;
                    }
                }
            }
        } finally {
            directoryReader.decRef();
        }

        return highlightMap;
    }

    /**
     * What pass 1 hands across the SQL phase: the best score per matching application document id,
     * and the query that matched them, so pass 2 can ask the same question of one document.
     *
     * <p>Deliberately carries neither a reader nor a Lucene doc number: both belong to a single
     * reader generation, and an arbitrary amount of SQL work runs between the passes.
     */
    static final class SearchResult {
        private final Query query;

        private final Map<String, Float> scores;

        SearchResult(Query query, Map<String, Float> scores) {
            this.query = query;
            this.scores = scores;
        }

        Query getQuery() {
            return query;
        }

        Set<String> getDocumentIds() {
            return scores.keySet();
        }
    }

    /**
     * Build Lucene document from database document.
     *
     * @param document Document
     * @param commentList Contents of the active comments of the document
     * @return Document
     */
    private org.apache.lucene.document.Document getDocumentFromDocument(Document document, List<String> commentList) {
        org.apache.lucene.document.Document luceneDocument = new org.apache.lucene.document.Document();
        luceneDocument.add(new StringField("id", document.getId(), Field.Store.YES));
        luceneDocument.add(new StringField("doctype", "document", Field.Store.YES));
        luceneDocument.add(new TextField("title", document.getTitle(), Field.Store.NO));
        if (document.getDescription() != null) {
            // Index the tag-stripped plain-text projection: a rich HTML description must be
            // searchable by the words it contains, never by its markup (an element name like
            // "script" from a neutralized payload must not become a search term).
            luceneDocument.add(new TextField("description",
                    DescriptionTextUtil.toPlainText(document.getDescription()), Field.Store.NO));
        }
        if (document.getSubject() != null) {
            luceneDocument.add(new TextField("subject", document.getSubject(), Field.Store.NO));
        }
        for (String comment : commentList) {
            luceneDocument.add(new TextField("comment", comment, Field.Store.NO));
        }
        if (document.getIdentifier() != null) {
            luceneDocument.add(new TextField("identifier", document.getIdentifier(), Field.Store.NO));
        }
        if (document.getPublisher() != null) {
            luceneDocument.add(new TextField("publisher", document.getPublisher(), Field.Store.NO));
        }
        if (document.getFormat() != null) {
            luceneDocument.add(new TextField("format", document.getFormat(), Field.Store.NO));
        }
        if (document.getSource() != null) {
            luceneDocument.add(new TextField("source", document.getSource(), Field.Store.NO));
        }
        if (document.getType() != null) {
            luceneDocument.add(new TextField("type", document.getType(), Field.Store.NO));
        }
        if (document.getCoverage() != null) {
            luceneDocument.add(new TextField("coverage", document.getCoverage(), Field.Store.NO));
        }
        if (document.getRights() != null) {
            luceneDocument.add(new TextField("rights", document.getRights(), Field.Store.NO));
        }

        return luceneDocument;
    }

    /**
     * Build Lucene document from file.
     *
     * @param file File
     * @return Document
     */
    private org.apache.lucene.document.Document getDocumentFromFile(File file) {
        org.apache.lucene.document.Document luceneDocument = new org.apache.lucene.document.Document();
        luceneDocument.add(new StringField("id", file.getId(), Field.Store.YES));
        luceneDocument.add(new StringField("doctype", "file", Field.Store.YES));
        if (file.getName() != null) {
            luceneDocument.add(new TextField("filename", file.getName(), Field.Store.NO));
        }
        if (file.getDocumentId() != null) {
            luceneDocument.add(new StringField("document_id", file.getDocumentId(), Field.Store.YES));
        }
        if (file.getContent() != null) {
            luceneDocument.add(new TextField("content", file.getContent(), Field.Store.YES));
        }

        return luceneDocument;
    }

    /**
     * Acquires a LEASE on the current directory reader, reopening it if the index has changed.
     *
     * <p>Every caller must release it — {@code try { ... } finally { reader.decRef(); }}. The lease is
     * what lets a search read from a reader for as long as it needs without blocking a writer: when
     * the index changes, the replacement below drops only the CACHE's reference, so a reader a pass
     * is still reading from stays alive until that pass releases it and is closed for real only then.
     * Closing it outright instead would end a concurrent search in an AlreadyClosedException in the
     * middle of a user's request.
     *
     * @return a leased directory reader, or null if there is nothing indexed yet
     */
    synchronized DirectoryReader acquireDirectoryReader() {
        if (directoryReader == null) {
            try {
                if (!DirectoryReader.indexExists(directory)) {
                    return null;
                }
                directoryReader = DirectoryReader.open(directory);
            } catch (IOException e) {
                log.error("Error creating the directory reader", e);
            }
        } else {
            try {
                DirectoryReader newReader = DirectoryReader.openIfChanged(directoryReader);
                if (newReader != null) {
                    // Drops the cache's reference only; a pass that leased this reader keeps it alive.
                    directoryReader.close();
                    directoryReader = newReader;
                    // Release the superseded generation's suggester eagerly. Its validity is decided
                    // by reader IDENTITY, so this frees the transducer rather than invalidating it.
                    suggester = null;
                    suggesterReader = null;
                }
            } catch (IOException e) {
                log.error("Error while reopening the directory reader", e);
            }
        }
        if (directoryReader == null) {
            return null;
        }
        directoryReader.incRef();
        return directoryReader;
    }

    /**
     * Encapsulate a process into a Lucene context, reporting whether the write durably committed.
     *
     * <p>Failures are still swallowed (logged, no rethrow) so a transient index error never aborts the
     * caller's live work — but the boolean lets a caller that needs to record durable completion (the file
     * processing pipeline, issue #159) distinguish a committed write from a swallowed failure, instead of
     * marking a file processed whose index write silently failed.
     *
     * @param runnable Runnable
     * @return true if the write committed, false if it failed and the commit was skipped
     */
    private boolean handle(LuceneRunnable runnable) {
        try {
            runnable.run(indexWriter);
            indexWriter.commit();
            return true;
        } catch (Exception e) {
            log.error("Error in index writing, skipping commit", e);
            return false;
        }
    }

    /**
     * Lucene runnable.
     *
     * @author bgamard
     */
    private interface LuceneRunnable {
        /**
         * Code to run in a Lucene context.
         *
         * @param indexWriter Index writer
         * @throws Exception e
         */
        void run(IndexWriter indexWriter) throws Exception;
    }

    /**
     * Whether title matching should fold case under {@link #UNICODE_FOLDING_COLLATION}.
     *
     * <p>Only PostgreSQL needs it: H2's lower() already applies Java's Unicode case rules. The
     * collation exists only on a server built with ICU, and works only on a UTF8 database; a
     * reference to it anywhere else fails the whole query, so the catalog is asked first and the
     * search falls back to the database's own lower(). The answer is read per search instead of
     * being cached, because it belongs to the database the entity manager is connected to.
     *
     * @return True if the current database can fold case under that collation
     */
    private static boolean hasUnicodeCaseFoldingCollation() {
        EntityManager em = ThreadLocalContext.get().getEntityManager();
        Dialect dialect = em.getEntityManagerFactory().unwrap(SessionFactoryImplementor.class)
                .getJdbcServices().getDialect();
        if (!(dialect instanceof PostgreSQLDialect)) {
            return false;
        }
        Object usable = em.createNativeQuery("select getdatabaseencoding() = 'UTF8' and exists "
                        + "(select 1 from pg_collation where collname = :collation)")
                .setParameter("collation", UNICODE_FOLDING_COLLATION)
                .getSingleResult();
        return Boolean.TRUE.equals(usable);
    }

    /**
     * Make a user's term match only itself inside a LIKE pattern.
     *
     * @param term Raw search term
     * @return Term with the LIKE wildcards and the escape character escaped
     */
    private static String escapeLike(String term) {
        StringBuilder escaped = new StringBuilder(term.length());
        for (char c : term.toCharArray()) {
            if (c == LIKE_ESCAPE || c == '%' || c == '_') {
                escaped.append(LIKE_ESCAPE);
            }
            escaped.append(c);
        }
        return escaped.toString();
    }
}
