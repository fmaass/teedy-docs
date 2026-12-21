package com.sismics.docs.core.util.indexing;

import com.google.common.eventbus.AllowConcurrentEvents;
import com.google.common.eventbus.EventBus;
import com.google.common.eventbus.Subscribe;
import com.sismics.BaseTest;
import com.sismics.docs.core.constant.ConfigType;
import com.sismics.docs.core.dao.DocumentDao;
import com.sismics.docs.core.dao.UserDao;
import com.sismics.docs.core.event.RebuildIndexAsyncEvent;
import com.sismics.docs.core.model.context.AppContext;
import com.sismics.docs.core.model.jpa.Document;
import com.sismics.docs.core.model.jpa.User;
import com.sismics.docs.core.util.DirectoryUtil;
import com.sismics.docs.core.util.TransactionUtil;
import com.sismics.util.context.ThreadLocalContext;
import org.apache.lucene.analysis.standard.StandardAnalyzer;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.StringField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.store.Directory;
import org.apache.lucene.store.NIOFSDirectory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.stream.Stream;

/**
 * How many rebuilds the starts over an index of an older version schedule.
 *
 * <p>The index is written here directly, as an older version left it: entries, and no version. The starts
 * run on a bus that holds rebuild events back and does not run them, which is the state of a server that stops
 * before its scheduled rebuild has done anything.
 */
public class TestAcceptIndexUpgradeBoot extends BaseTest {
    /** The rebuild events the last start posted. None of them has reached a listener. */
    private List<RebuildIndexAsyncEvent> scheduled;

    @BeforeEach
    public void seedOldIndex() throws Exception {
        shutDown();
        String documentId = seedDocument();
        TransactionUtil.handle(() -> ThreadLocalContext.get().getEntityManager()
                .createNativeQuery("update T_CONFIG set CFG_VALUE_C = 'FILE' where CFG_ID_C = :id")
                .setParameter("id", ConfigType.LUCENE_DIRECTORY_STORAGE.name()).executeUpdate());

        Path path = DirectoryUtil.getLuceneDirectory();
        try (Stream<Path> files = Files.walk(path)) {
            files.sorted(Comparator.reverseOrder()).map(Path::toFile).forEach(java.io.File::delete);
        }
        Files.createDirectories(path);
        try (Directory directory = new NIOFSDirectory(path);
             IndexWriter writer = new IndexWriter(directory, new IndexWriterConfig(new StandardAnalyzer()))) {
            org.apache.lucene.document.Document entry = new org.apache.lucene.document.Document();
            entry.add(new StringField("id", documentId, Field.Store.YES));
            entry.add(new StringField("doctype", "document", Field.Store.YES));
            entry.add(new TextField("title", "Altbestand", Field.Store.NO));
            writer.addDocument(entry);
        }
    }

    @AfterEach
    public void tearDownAppContext() throws Exception {
        field("duringStartUp").set(null, null);
        shutDown();
    }

    /**
     * Every start schedules one rebuild as long as none has run, and no start does after one has.
     */
    @Test
    public void testEveryStartSchedulesOneRebuildUntilItHasRun() throws Exception {
        Assertions.assertEquals(1, rebuildsScheduledByAStart(), "first start on the old index");
        shutDown();
        Assertions.assertEquals(1, rebuildsScheduledByAStart(), "second start, the rebuild has not run yet");
        runScheduledRebuild();
        shutDown();
        Assertions.assertEquals(0, rebuildsScheduledByAStart(), "start after the completed rebuild");
    }

    /**
     * A rebuild that breaks off half way leaves the index outdated. The table of the files is out of reach
     * while it runs, so it cannot have indexed everything.
     */
    @Test
    public void testRebuildThatBreaksOffIsScheduledAgain() throws Exception {
        Assertions.assertEquals(1, rebuildsScheduledByAStart(), "first start on the old index");
        execute("alter table T_FILE rename to T_FILE_AWAY");
        try {
            runScheduledRebuild();
        } finally {
            execute("alter table T_FILE_AWAY rename to T_FILE");
        }
        shutDown();
        Assertions.assertEquals(1, rebuildsScheduledByAStart(), "start after the rebuild that broke off");
    }

    /**
     * Starts the application as the server does and returns how many rebuilds that scheduled. Afterwards the
     * application has its own bus back, so what a rebuild posts reaches its listeners.
     */
    private int rebuildsScheduledByAStart() throws Exception {
        scheduled = new CopyOnWriteArrayList<>();
        EventBus holdingBus = new EventBus();
        holdingBus.register(new RebuildHolder(scheduled));
        EventBus[] realBus = new EventBus[1];
        field("duringStartUp").set(null, (Runnable) () -> {
            try {
                realBus[0] = AppContext.getInstance().getAsyncEventBus();
                field("asyncEventBus").set(AppContext.getInstance(), holdingBus);
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        TransactionUtil.handle(AppContext::getInstance);
        field("asyncEventBus").set(AppContext.getInstance(), realBus[0]);
        return scheduled.size();
    }

    /** Delivers the very event the last start posted. */
    private void runScheduledRebuild() {
        AppContext.getInstance().getAsyncEventBus().post(scheduled.get(0));
    }

    private static void shutDown() throws Exception {
        AppContext appContext = AppContext.peekInstance();
        if (appContext != null) {
            appContext.shutDown();
        }
        field("instance").set(null, null);
        field("constructing").set(null, null);
    }

    private static java.lang.reflect.Field field(String name) throws Exception {
        java.lang.reflect.Field field = AppContext.class.getDeclaredField(name);
        field.setAccessible(true);
        return field;
    }

    private static void execute(String statement) {
        TransactionUtil.handle(() ->
                ThreadLocalContext.get().getEntityManager().createNativeQuery(statement).executeUpdate());
    }

    private static String seedDocument() {
        String[] documentId = new String[1];
        TransactionUtil.handle(() -> {
            String username = "accept_" + UUID.randomUUID().toString().substring(0, 12);
            User user = new User();
            user.setUsername(username);
            user.setPassword("12345678");
            user.setEmail(username + "@docs.com");
            user.setRoleId("admin");
            user.setStorageQuota(100_000L);
            Document document = new Document();
            try {
                document.setUserId(new UserDao().create(user, username));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
            document.setLanguage("eng");
            document.setTitle("Altbestand");
            document.setCreateDate(new Date());
            documentId[0] = new DocumentDao().create(document, document.getUserId());
        });
        return documentId[0];
    }

    /** Keeps rebuild events and runs nothing. */
    public static class RebuildHolder {
        private final List<RebuildIndexAsyncEvent> events;

        RebuildHolder(List<RebuildIndexAsyncEvent> events) {
            this.events = events;
        }

        @Subscribe
        @AllowConcurrentEvents
        public void on(RebuildIndexAsyncEvent event) {
            events.add(event);
        }
    }
}
