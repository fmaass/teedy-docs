package com.sismics.docs.core.listener.async;

import com.google.common.eventbus.AllowConcurrentEvents;
import com.google.common.eventbus.Subscribe;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.FileDao;
import com.sismics.docs.core.dao.TagDao;
import com.sismics.docs.core.dao.TagMatchRuleDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.event.FileCreatedAsyncEvent;
import com.sismics.docs.core.event.FileEvent;
import com.sismics.docs.core.event.FileUpdatedAsyncEvent;
import com.sismics.docs.core.model.context.AppContext;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.DocumentTag;
import com.sismics.docs.core.model.jpa.File;
import com.sismics.docs.core.model.jpa.TagMatchRule;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.util.FileUtil;
import com.sismics.docs.core.util.RasterGenerationUtil;
import com.sismics.docs.core.util.RegexRulePolicy;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.docs.core.util.format.FormatHandler;
import com.sismics.docs.core.util.format.FormatHandlerUtil;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.text.MessageFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Listener on file processing.
 * 
 * @author bgamard
 */
public class FileProcessingAsyncListener {
    /**
     * Logger.
     */
    private static final Logger log = LoggerFactory.getLogger(FileProcessingAsyncListener.class);

    /**
     * How often one auto-tagging pass re-reads its matched rules after finding a tag gone. Each
     * re-read follows one merge that landed meanwhile; past that, links to dead tags are dropped.
     */
    private static final int MAX_RULE_RESOLUTIONS = 3;

    /**
     * File created.
     *
     * @param event File created event
     */
    @Subscribe
    @AllowConcurrentEvents
    public void on(final FileCreatedAsyncEvent event) {
        processEvent(event, true);
    }

    /**
     * File updated.
     *
     * @param event File updated event
     */
    @Subscribe
    @AllowConcurrentEvents
    public void on(final FileUpdatedAsyncEvent event) {
        processEvent(event, false);
    }

    /**
     * Process a file event, guaranteeing the in-memory processing marker is ALWAYS released and the
     * plaintext temp file deleted, whatever the outcome — including an {@link Error}, and including a
     * failure in the subscriber-entry logging (which is why the logging lives inside the protected body,
     * not before it). Without this guarantee a processing throw would strand the file's processing marker
     * until the JVM restarts, blocking any later rotation or reprocessing of that file.
     *
     * <p>The two releases are NESTED so a temp-delete failure cannot skip the marker release. On the
     * durable-commit path this listener is the sole owner of the release; on a producer rollback the
     * event is discarded and never delivered here, and the producer's registered rollback compensation
     * ({@link FileUtil#markProcessingWithRollbackCleanup}) owns the release instead — the two paths are
     * mutually exclusive, so the marker is released exactly once.</p>
     *
     * <p><b>Known limitation:</b> on the commit path the release depends on this listener actually
     * running. The async event bus is backed by a {@code ThreadPoolExecutor} with a
     * {@code CallerRunsPolicy}, so a full queue applies backpressure rather than rejecting; a transient
     * rejection under a running JVM does not occur (rejection only happens once the executor is shut
     * down at JVM stop). If delivery is nonetheless lost at shutdown, the in-memory marker lingers — this
     * is acceptable because it is process-local and cleared on the next JVM start.</p>
     *
     * @param event File event
     * @param isFileCreated True if the file was just created
     */
    private void processEvent(FileEvent event, boolean isFileCreated) {
        try {
            if (log.isInfoEnabled()) {
                log.info((isFileCreated ? "File created event: " : "File updated event: ") + event.toString());
            }
            FileProcessingOutcome outcome = processFile(event, isFileCreated);
            if (log.isInfoEnabled()) {
                log.info("File processing finished with outcome {} for file {}", outcome, event.getFileId());
            }
        } finally {
            // Deterministically delete the plaintext temp file this event carried, then release the
            // processing marker. All producers (upload, attach, manual re-process, EML import) hand
            // ownership of the decrypted/unencrypted file to this event; this is the single point where
            // its lifetime ends on the commit path. The releases are nested so a temp-delete failure
            // cannot skip the marker release. The PhantomReference sweep in FileService remains only as a
            // backstop.
            try {
                deleteUnencryptedFile(event);
            } finally {
                FileUtil.endProcessingFile(event.getFileId());
            }
        }
    }

    /**
     * Process a file :
     * Generate thumbnails
     * Extract and save text content
     *
     * <p>Returns an explicit {@link FileProcessingOutcome} so the durable per-file completion marker
     * (issue #159) is recorded ONLY on a real terminal state — not merely because the method returned.
     * Each swallowing step keeps its non-blocking live behaviour (a raster failure must never abort text
     * extraction) but now also feeds the outcome, and the search-critical steps (content extraction, the
     * index write, auto-tagging) gate completion. A reconciliation replay ({@link FileEvent#isReprocess()})
     * always takes the KEYED index write so a crash-retry cannot duplicate the Lucene doc.</p>
     *
     * @param event File event
     * @param isFileCreated True if the file was just created
     * @return the terminal outcome of this run
     */
    protected FileProcessingOutcome processFile(FileEvent event, boolean isFileCreated) {
        AtomicReference<File> file = new AtomicReference<>();
        AtomicReference<User> user = new AtomicReference<>();

        // Open a first transaction to get what we need to start the processing
        TransactionUtil.handle(() -> {
            // Generate thumbnail, extract content
            file.set(new FileDao().getActiveById(event.getFileId()));
            if (file.get() == null) {
                // The file has been deleted since
                return;
            }

            // Get the creating user from the database for its private key
            UserDao userDao = new UserDao();
            user.set(userDao.getById(file.get().getUserId()));
        });

        // Process the file outside of a transaction
        if (user.get() == null || file.get() == null) {
            // The user or file has been deleted/soft-deleted since; the marker release + temp cleanup run in
            // processEvent. Nothing is recorded complete: a soft-deleted row is excluded from the
            // reconciliation work-set, and an owner-less row the reconciler terminal-skips at decrypt time.
            return FileProcessingOutcome.RETRYABLE_FAILURE;
        }
        ExtractionResult extraction = extractContent(event, user.get(), file.get());

        // Open a new transaction to save the file content
        AtomicReference<String> documentId = new AtomicReference<>();
        AtomicReference<String> fileName = new AtomicReference<>();
        AtomicBoolean present = new AtomicBoolean(true);
        AtomicBoolean fencedOut = new AtomicBoolean(false);
        AtomicBoolean indexOk = new AtomicBoolean(true);
        TransactionUtil.handle(() -> {
            FileDao fileDao = new FileDao();
            // Lock the row FOR UPDATE so the ownership check below is not a TOCTOU: a concurrent claim or
            // completion (both row-locking bulk updates) serialize against this write.
            File freshFile = fileDao.getActiveByIdForUpdate(event.getFileId());
            if (freshFile == null) {
                present.set(false);
                return;
            }

            // Fence the WRITES, not just the completion stamp, so a stale reconciliation claimant past its
            // lease (already reclaimed by a successor) or a live listener racing an active replay cannot
            // overwrite the current owner's content/index. The gate is by event PROVENANCE:
            //  - replay (has a token): the row's token must still equal ours. A reclaim writes a NEW token and
            //    a completion clears it to null, so a stale claimant no longer matches and is fenced out.
            //  - first-time live create (FileCreatedAsyncEvent, no token): token IS NULL AND processed IS
            //    NULL. This event must NEVER write over completed state — the exploit it closes is a paused
            //    live create resuming after a reconciler replay completed (token cleared to null) and
            //    clobbering the recovered content with a stale/failed extraction.
            //  - recurring live obligation (FileUpdatedAsyncEvent from attach / manual reprocess, no token):
            //    token IS NULL only, so a legitimate re-index of an already-processed file still works. This
            //    weaker arm is only reachable by a FileUpdatedAsyncEvent (isFileCreated == false); a stale
            //    first-processing listener is always a FileCreatedAsyncEvent (isFileCreated == true) and can
            //    never reach it.
            // The DB gate runs BEFORE the index write, so a fenced-out worker touches neither store.
            String myToken = event.getProcessingToken();
            boolean owns;
            if (myToken != null) {
                owns = myToken.equals(freshFile.getProcessingToken());
            } else if (isFileCreated) {
                owns = freshFile.getProcessingToken() == null && freshFile.getProcessed() == null;
            } else {
                owns = freshFile.getProcessingToken() == null;
            }
            if (!owns) {
                fencedOut.set(true);
                return;
            }

            freshFile.setContent(extraction.content());
            fileDao.update(freshFile);

            // Keyed (upsert) index write on EVERY path: updateFile deletes any existing doc for this id then
            // adds, so a live first-index and a reconciliation replay can never leave two docs for one file,
            // and a crash-retry is idempotent. (The append-only createFile would duplicate the doc.)
            indexOk.set(writeFileIndex(freshFile));

            documentId.set(freshFile.getDocumentId());
            fileName.set(freshFile.getName());
        });
        if (!present.get() || fencedOut.get()) {
            // Deleted between the two transactions, or fenced out because another worker owns/completed the
            // row: write nothing and do not record completion (the rightful owner handles it).
            return FileProcessingOutcome.RETRYABLE_FAILURE;
        }

        // Apply auto-tagging rules. A benign "no rules table yet" is a no-op success (handled inside); a real
        // auto-tag transaction failure propagates here and downgrades the outcome to retryable.
        boolean autoTagOk = true;
        if (documentId.get() != null) {
            try {
                applyAutoTagRules(documentId.get(), fileName.get(), extraction.content());
            } catch (Exception e) {
                log.error("Auto-tagging failed for document " + documentId.get(), e);
                autoTagOk = false;
            }
        }

        // Completion-required = {content resolved, index write ok, auto-tag ok}. A raster/thumbnail failure
        // is recorded and logged inside extractContent but does NOT block completion (a cosmetic,
        // on-demand-regenerable filesystem artifact must not force infinite retry of a file whose text
        // extracted). The residual — searchable+tagged but thumbnail-less after a persistent raster failure
        // — is the pre-existing behaviour, documented in #159.
        FileProcessingOutcome outcome = (extraction.handlerFailed() || !indexOk.get() || !autoTagOk)
                ? FileProcessingOutcome.RETRYABLE_FAILURE
                : FileProcessingOutcome.COMPLETE;
        if (outcome == FileProcessingOutcome.COMPLETE) {
            recordCompletion(event);
        }
        return outcome;
    }

    /**
     * Write a file into the search index (keyed upsert) and report whether the write durably committed.
     * The keyed form is used on EVERY path so a live first-index and a reconciliation replay converge to a
     * single doc and a crash-retry is idempotent. Protected so a test can force an index-write failure and
     * assert the pipeline records it as a retryable failure — the completion marker must NOT be written when
     * the index write fails (#159).
     *
     * @param file File to index
     * @return true if the index write committed
     */
    protected boolean writeFileIndex(File file) {
        return AppContext.getInstance().getIndexingHandler().updateFile(file);
    }

    /**
     * Record the durable per-file completion marker (issue #159) via the fenced compare-and-swap. A
     * reconciliation replay carries the claim's fencing token, so a claimant whose lease expired and was
     * reclaimed by a later cycle cannot mark a successor's work complete; a live event carries no token and
     * only stamps while the row is unclaimed (if a reconciler has claimed it, the live stamp is a no-op and
     * the reconciler's replay owns completion). All time comes from the database clock, never a per-JVM one.
     *
     * @param event File event whose file reached a terminal COMPLETE state
     */
    private void recordCompletion(FileEvent event) {
        TransactionUtil.handle(() -> {
            FileDao fileDao = new FileDao();
            Date dbNow = fileDao.getDatabaseTime();
            String token = event.getProcessingToken();
            if (token == null) {
                fileDao.markProcessedIfUnclaimed(event.getFileId(), dbNow);
            } else {
                fileDao.markProcessedIfClaimant(event.getFileId(), token, dbNow);
            }
        });
    }

    /**
     * Delete the plaintext temporary file carried by a file event, if any. Routes through the shared
     * guarded delete so the stored-file alias (a null-private-key decrypt, in unit-test mode) is never
     * deleted — the same guard the producers' rollback compensation uses.
     *
     * @param event File event
     */
    void deleteUnencryptedFile(FileEvent event) {
        FileUtil.deleteTempGuarded(event.getFileId(), event.getUnencryptedFile());
    }

    /**
     * Read a file's current rotation FRESH from the database, in its own short transaction. Called
     * from inside the raster helper's per-file lock so the value cannot be stale relative to a
     * concurrent rotate. A file deleted since (no row) contributes 0 (upright).
     *
     * @param fileId File ID
     * @return The stored rotation ({0,90,180,270}), or 0 if the file no longer exists
     */
    private int readFreshRotation(String fileId) {
        AtomicReference<Integer> rotation = new AtomicReference<>(0);
        TransactionUtil.handle(() -> {
            File fresh = new FileDao().getActiveById(fileId);
            if (fresh != null) {
                rotation.set(fresh.getRotation());
            }
        });
        return rotation.get();
    }

    /**
     * The outcome of content extraction: the extracted text (may be null) and whether a PRESENT format
     * handler failed. A null content with {@code handlerFailed=false} is the legitimate no-handler /
     * unsupported-format resting state (a terminal success), whereas {@code handlerFailed=true} is a
     * retryable failure the swallowing catch would otherwise make indistinguishable from it (#159).
     *
     * @param content Extracted text content (may be null)
     * @param handlerFailed True when a matched format handler threw while extracting
     */
    private record ExtractionResult(String content, boolean handlerFailed) {
    }

    /**
     * Extract text content from a file.
     * This is executed outside of a transaction.
     *
     * @param event File event
     * @param user User whom created the file
     * @param file Fresh file
     * @return the extracted content and whether a present handler failed
     */
    private ExtractionResult extractContent(FileEvent event, User user, File file) {
        // Find a format handler
        FormatHandler formatHandler = FormatHandlerUtil.find(file.getMimeType());
        if (formatHandler == null) {
            log.info("Format unhandled: " + file.getMimeType());
            return new ExtractionResult(null, false);
        }

        // Generate file variations through the single shared, rotation-aware raster helper so a
        // reprocess or re-upload always bakes the file's currently stored rotation (R11) rather than
        // reverting it. The rotation is read FRESH from the DB INSIDE the helper's per-file lock (not
        // from the file loaded in the opening transaction): a reprocess that races a rotate must not
        // capture a stale 0 and install upright rasters while the DB says 90. This writer does not
        // update the rotation itself (content is saved in a separate transaction), so its persist step
        // is a no-op.
        try {
            RasterGenerationUtil.regenerateRasters(file.getId(), event.getUnencryptedFile(),
                    file.getMimeType(), () -> readFreshRotation(file.getId()), user.getPrivateKey(),
                    () -> { });
        } catch (Throwable e) {
            log.error("Unable to generate thumbnails for: " + file, e);
        }

        // Extract text content from the file
        long startTime = System.currentTimeMillis();
        String content = null;
        boolean handlerFailed = false;
        log.info("Start extracting content from: " + file);
        try {
            content = formatHandler.extractContent(event.getLanguage(), event.getUnencryptedFile());
        } catch (Throwable e) {
            log.error("Error extracting content from: " + file, e);
            handlerFailed = true;
        }
        log.info(MessageFormat.format("File content extracted in {0}ms: " + file.getId(), System.currentTimeMillis() - startTime));

        return new ExtractionResult(content, handlerFailed);
    }

    /**
     * Evaluate all enabled tag match rules against a document's file and apply
     * matching tags.
     *
     * @param docId Document ID
     * @param fileName File name (may be null)
     * @param content Extracted text content (may be null)
     */
    private void applyAutoTagRules(String docId, String fileName, String content) {
        TransactionUtil.handle(() -> {
            List<TagMatchRule> rules;
            try {
                rules = new TagMatchRuleDao().findAllEnabled();
            } catch (Exception e) {
                log.debug("Unable to load tag match rules (table may not exist yet)", e);
                return;
            }
            if (rules.isEmpty()) {
                return;
            }

            // Lock the parent document row FOR UPDATE before the query-existing-then-insert-missing below.
            // There is no unique (document, tag) constraint, so two files of one document processing at once
            // — or a reconciliation replay racing the live process — could otherwise each observe the same
            // missing link and both insert it. Serializing on the document row makes the read-then-insert
            // race-free (#159). A trashed/deleted document returns null: nothing to tag.
            DocumentDao documentDao = new DocumentDao();
            Document doc = documentDao.getActiveByIdForUpdate(docId);
            if (doc == null) {
                return;
            }
            String docTitle = doc.getTitle();

            List<TagMatchRule> matched = new ArrayList<>();
            for (TagMatchRule rule : rules) {
                String target = switch (rule.getRuleType()) {
                    case "TITLE_REGEX" -> docTitle;
                    case "FILENAME_REGEX" -> fileName;
                    case "CONTENT_REGEX" -> content;
                    default -> null;
                };
                if (target == null) {
                    continue;
                }
                if (ruleMatches(rule, target)) {
                    matched.add(rule);
                }
            }

            int added = applyMatchedRules(docId, matched);
            if (added > 0) {
                log.info("Auto-tagging applied {} new tag(s) to document {}", added, docId);
            }
        });
    }

    /**
     * Links a document to the tags of the rules that matched it, skipping tags it already carries.
     * The caller holds the document's row lock.
     *
     * <p>Public so the link step can be exercised directly against rule objects that have gone
     * stale since they were read, including from the PostgreSQL suite where the lock waits are real.</p>
     *
     * @param docId Document ID
     * @param matched The rules that matched, as read at the start of the run
     * @return the number of links inserted
     */
    public static int applyMatchedRules(String docId, List<TagMatchRule> matched) {
        Set<String> ruleIds = new LinkedHashSet<>();
        Set<String> newTagIds = new LinkedHashSet<>();
        for (TagMatchRule rule : matched) {
            ruleIds.add(rule.getId());
            newTagIds.add(rule.getTagId());
        }
        // The rules were read before any of this, and a tag merge can have moved one to its
        // target and deleted the tag it matched with since. Lock the tags, and while one turns out
        // gone, ask the rules again where they point now; a merge that commits after the lock
        // waits for this transaction and then finds and relinks what it adds.
        TagDao tagDao = new TagDao();
        TagMatchRuleDao ruleDao = new TagMatchRuleDao();
        for (int attempt = 0; !newTagIds.isEmpty(); attempt++) {
            Set<String> live = tagDao.lockLiveForLinking(newTagIds);
            if (live.containsAll(newTagIds) || attempt == MAX_RULE_RESOLUTIONS) {
                newTagIds.retainAll(live);
                break;
            }
            newTagIds = ruleDao.findCurrentTagIds(ruleIds);
        }
        int added = 0;
        if (!newTagIds.isEmpty()) {
            // Get existing tag links to avoid duplicates
            jakarta.persistence.EntityManager em = com.sismics.util.context.ThreadLocalContext.get().getEntityManager();
            jakarta.persistence.Query existingQuery = em.createQuery(
                    "select dt.tagId from DocumentTag dt where dt.documentId = :documentId and dt.deleteDate is null");
            existingQuery.setParameter("documentId", docId);
            @SuppressWarnings("unchecked")
            List<String> existingTagIds = existingQuery.getResultList();

            for (String tagId : newTagIds) {
                if (!existingTagIds.contains(tagId)) {
                    DocumentTag dt = new DocumentTag();
                    dt.setId(UUID.randomUUID().toString());
                    dt.setDocumentId(docId);
                    dt.setTagId(tagId);
                    em.persist(dt);
                    added++;
                }
            }
        }
        return added;
    }

    /**
     * Evaluate one persisted rule against a target text under {@link RegexRulePolicy}.
     *
     * <p>The policy bounds the wait for compilation and matching even if the matcher reads
     * no input. Invalid patterns, timeouts and matcher stack exhaustion quarantine the rule
     * with one warning. If evaluation is unavailable or the caller is interrupted, skip the
     * rule silently for this file so it can still match later files.
     *
     * <p>Package-private and static so rule evaluation can be exercised directly against
     * DAO-level rule objects in unit tests.
     *
     * @param rule Persisted tag match rule
     * @param target Target text
     * @return True when the rule pattern occurs in the target
     */
    static boolean ruleMatches(TagMatchRule rule, String target) {
        if (quarantinedRules.get(quarantineKey(rule.getId(), rule.getPattern())) != null) {
            return false;
        }
        try {
            return RegexRulePolicy.find(rule.getPattern(), target);
        } catch (RegexRulePolicy.EvaluationUnavailableException e) {
            return false;
        } catch (Exception e) {
            if (shouldWarnSkip(rule.getId(), rule.getPattern())) {
                log.warn("Tag match rule {} skipped (pattern invalid or evaluation aborted): {}",
                        rule.getId(), rule.getPattern());
            }
            return false;
        }
    }

    /**
     * QUARANTINE for rule id + pattern combinations whose evaluation failed (invalid pattern,
     * deadline timeout, matcher stack exhaustion). Rule evaluation runs once per rule per
     * PROCESSED FILE, so without the quarantine every upload re-pays the full evaluation cost of
     * a bad rule (up to the 2 s deadline each) and re-logs the warning — any uploader can amplify
     * one bad persisted rule into unbounded work and log growth. Entries key on id + pattern, so
     * editing the rule's pattern releases it. Bounded LRU so a rotating pattern population cannot
     * grow it without limit; access-ordered so live entries survive.
     */
    private static final int QUARANTINE_CACHE_CAPACITY = 1024;
    private static final Map<String, Boolean> quarantinedRules =
            Collections.synchronizedMap(new LinkedHashMap<>(64, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<String, Boolean> eldest) {
                    return size() > QUARANTINE_CACHE_CAPACITY;
                }
            });

    private static String quarantineKey(String ruleId, String pattern) {
        return ruleId + ' ' + pattern;
    }

    /**
     * Quarantine a failed rule and decide whether its skip warning should be emitted: once per
     * rule id + pattern, re-warning (and re-evaluating) only when the rule's pattern changes.
     *
     * @param ruleId Rule id
     * @param pattern Rule pattern
     * @return True when the warning should be logged
     */
    static boolean shouldWarnSkip(String ruleId, String pattern) {
        return quarantinedRules.put(quarantineKey(ruleId, pattern), Boolean.TRUE) == null;
    }
}
