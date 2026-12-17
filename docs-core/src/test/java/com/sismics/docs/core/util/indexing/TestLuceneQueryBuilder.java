package com.sismics.docs.core.util.indexing;

import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.analysis.standard.StandardAnalyzer;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.queryparser.simple.SimpleQueryParser;
import org.apache.lucene.search.BooleanClause;
import org.apache.lucene.search.BooleanQuery;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.Query;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.search.TopDocs;
import org.apache.lucene.store.ByteBuffersDirectory;
import org.apache.lucene.store.Directory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;

/**
 * Characterization + behavior tests for the free-text Lucene query building used by document
 * search.
 *
 * <p>The first two tests are CHARACTERIZATION tests: they document the pre-#53 baseline of the
 * stock {@link SimpleQueryParser} path (bare term = whole-term match only, explicit wildcard
 * works). They must pass on BOTH the old and the new code — they pin the operator semantics we
 * must never regress. The remaining tests assert the #53 forgiving-search behavior added by
 * {@link LuceneSearchQueryBuilder}.
 */
public class TestLuceneQueryBuilder {
    private static final String[] FIELDS = {"title", "description", "subject", "identifier",
            "publisher", "format", "source", "type", "coverage", "rights", "filename", "content"};

    private Directory directory;
    private Analyzer analyzer;

    @BeforeEach
    public void setUp() throws Exception {
        directory = new ByteBuffersDirectory();
        analyzer = new StandardAnalyzer();
    }

    @AfterEach
    public void tearDown() throws Exception {
        directory.close();
        analyzer.close();
    }

    private void index(String title, String content) throws Exception {
        try (IndexWriter writer = new IndexWriter(directory, new IndexWriterConfig(new StandardAnalyzer()))) {
            Document doc = new Document();
            doc.add(new TextField("title", title, Field.Store.YES));
            doc.add(new TextField("content", content, Field.Store.YES));
            writer.addDocument(doc);
        }
    }

    /**
     * Run a query across the same SHOULD-across-fields shape the production search uses and return
     * the number of matching documents.
     */
    private int hits(Query query) throws Exception {
        try (DirectoryReader reader = DirectoryReader.open(directory)) {
            IndexSearcher searcher = new IndexSearcher(reader);
            TopDocs topDocs = searcher.search(query, 100);
            return topDocs.scoreDocs.length;
        }
    }

    /**
     * The stock parser path (baseline): OR the raw query across every field via SimpleQueryParser.
     * This is the pre-#53 behavior.
     */
    private Query stockQuery(String search) {
        BooleanQuery.Builder builder = new BooleanQuery.Builder();
        for (String field : FIELDS) {
            SimpleQueryParser parser = new SimpleQueryParser(analyzer, field);
            parser.setDefaultOperator(BooleanClause.Occur.MUST);
            builder.add(parser.parse(search), BooleanClause.Occur.SHOULD);
        }
        return builder.build();
    }

    /**
     * The #53 forgiving query: OR the per-field forgiving query across every field.
     */
    private Query forgivingQuery(String search) {
        BooleanQuery.Builder builder = new BooleanQuery.Builder();
        for (String field : FIELDS) {
            builder.add(LuceneSearchQueryBuilder.build(analyzer, field, search), BooleanClause.Occur.SHOULD);
        }
        return builder.build();
    }

    // ----------------------------------------------------------------------------------------
    // CHARACTERIZATION (baseline) — the stock SimpleQueryParser path
    // ----------------------------------------------------------------------------------------

    @Test
    public void baselineBareTermDoesNotMatchCompound() throws Exception {
        // A German compound is emitted as ONE token by StandardAnalyzer. A bare partial term does
        // NOT match it with the stock parser — this is the exact gap #53 closes.
        index("Übungsleitervertrag", "");
        Assertions.assertEquals(0, hits(stockQuery("Übungsleit")),
                "baseline: bare partial term must NOT match the compound (whole-term semantics)");
    }

    @Test
    public void baselineExplicitWildcardMatchesCompound() throws Exception {
        // The operators are already enabled (two-arg ctor -> flags=-1); explicit wildcard already
        // works.
        index("Übungsleitervertrag", "");
        Assertions.assertTrue(hits(stockQuery("Übungsleit*")) >= 1,
                "baseline: explicit trailing wildcard already matches the compound");
    }

    // ----------------------------------------------------------------------------------------
    // #53 forgiving search behavior
    // ----------------------------------------------------------------------------------------

    @Test
    public void bareTermNowMatchesCompound() throws Exception {
        // The core #53 acceptance: a bare partial term finds the longer compound with no reindex.
        index("Übungsleitervertrag", "");
        Assertions.assertTrue(hits(forgivingQuery("Übungsleit")) >= 1,
                "bare 'Übungsleit' must find 'Übungsleitervertrag'");
    }

    @Test
    public void exactRankedAbovePrefixRankedAboveFuzzy() throws Exception {
        // exact^3 > prefix^1 > fuzzy^0.5 : an exact-token doc must outrank a prefix-only doc which
        // must outrank a fuzzy-only doc for the same query term.
        try (IndexWriter writer = new IndexWriter(directory, new IndexWriterConfig(new StandardAnalyzer()))) {
            Document exact = new Document();
            exact.add(new TextField("title", "vertrag", Field.Store.YES));
            exact.add(new TextField("content", "exact", Field.Store.YES));
            writer.addDocument(exact);

            Document prefix = new Document();
            prefix.add(new TextField("title", "vertragspartner", Field.Store.YES));
            prefix.add(new TextField("content", "prefix", Field.Store.YES));
            writer.addDocument(prefix);

            Document fuzzy = new Document();
            fuzzy.add(new TextField("title", "vertrog", Field.Store.YES));
            fuzzy.add(new TextField("content", "fuzzy", Field.Store.YES));
            writer.addDocument(fuzzy);
        }

        Query q = forgivingQuery("vertrag");
        try (DirectoryReader reader = DirectoryReader.open(directory)) {
            IndexSearcher searcher = new IndexSearcher(reader);
            TopDocs topDocs = searcher.search(q, 10);
            Assertions.assertEquals(3, topDocs.scoreDocs.length, "all three docs match");
            String first = searcher.storedFields().document(topDocs.scoreDocs[0].doc).get("content");
            String second = searcher.storedFields().document(topDocs.scoreDocs[1].doc).get("content");
            String third = searcher.storedFields().document(topDocs.scoreDocs[2].doc).get("content");
            Assertions.assertEquals("exact", first, "exact match ranks first");
            Assertions.assertEquals("prefix", second, "prefix match ranks second");
            Assertions.assertEquals("fuzzy", third, "fuzzy match ranks last");
        }
    }

    @Test
    public void multiTermAndPreserved() throws Exception {
        // Two bare terms are AND-ed (MUST between terms): a doc with only one term must NOT match.
        // The trailing term is the partial-compound one (prefix applies to the LAST term only).
        try (IndexWriter writer = new IndexWriter(directory, new IndexWriterConfig(new StandardAnalyzer()))) {
            Document both = new Document();
            both.add(new TextField("title", "muster Übungsleitervertrag", Field.Store.YES));
            both.add(new TextField("content", "", Field.Store.YES));
            writer.addDocument(both);

            Document one = new Document();
            one.add(new TextField("title", "Übungsleitervertrag", Field.Store.YES));
            one.add(new TextField("content", "", Field.Store.YES));
            writer.addDocument(one);
        }
        Assertions.assertEquals(1, hits(forgivingQuery("muster Übungsleit")),
                "both bare terms must be required (AND)");
    }

    @Test
    public void shortTermFuzzyGatedOff() throws Exception {
        // A short term (<4 chars) must NOT fuzzy-match a 1-edit neighbour.
        index("cat", "");
        // "car" is 1 edit from "cat" but 3 chars -> fuzzy gated to 0 edits, and it is not a prefix.
        Assertions.assertEquals(0, hits(forgivingQuery("car")),
                "short term (<4) must not fuzzy-match a neighbour");
    }

    @Test
    public void mediumTermFuzzyOneEdit() throws Exception {
        // A 4-7 char term tolerates 1 edit AFTER the first two characters. The fuzzy arm carries a
        // prefixLength of 2 (#290): the automaton no longer scans the whole term dictionary, at the
        // cost of typos inside the first two characters. "helko" keeps the "he" prefix and is 1 edit
        // from "hello"; "hallo" differs in the SECOND character, so it is out of the fuzzy arm's
        // reach - the negative twin that pins the new boundary.
        index("hello", "");
        Assertions.assertTrue(hits(forgivingQuery("helko")) >= 1,
                "medium term must fuzzy-match within 1 edit after the first two characters");
        Assertions.assertEquals(0, hits(forgivingQuery("hallo")),
                "a typo INSIDE the first two characters must no longer match (fuzzy prefixLength 2)");
    }

    @Test
    public void prefixRanksAboveFuzzyEvenWhenFuzzyIsRare() throws Exception {
        // The tier order must NOT depend on term rarity. Construct the adversarial case the boosts
        // alone would fail: the PREFIX-matched token is COMMON (low IDF -> low BM25) while the
        // FUZZY-matched token is RARE (high IDF -> high BM25). With a plain boosted FuzzyQuery the
        // rare fuzzy hit could outscore the common prefix hit; the ConstantScoreQuery wrapper makes
        // the fuzzy arm a FLAT 0.5 so prefix (flat ~1.0) strictly wins regardless of IDF.
        try (IndexWriter writer = new IndexWriter(directory, new IndexWriterConfig(new StandardAnalyzer()))) {
            // The prefix-matching token "vertragxyz" is COMMON (1000+1 docs -> very low IDF). It is
            // 3 edits from "vertrag", so it matches the PREFIX arm but NOT the fuzzy arm (gate=1) —
            // i.e. it earns ONLY the prefix score, not prefix+fuzzy. This isolates the
            // prefix-vs-fuzzy comparison (a token within 1 edit would also earn the fuzzy arm and
            // trivially win regardless of the fix). The corpus is deliberately LARGE: a rare 1-doc
            // fuzzy term's BM25/IDF then exceeds 2× the prefix's constant score, so a PLAIN
            // (non-constant-scored) fuzzy arm would rank the fuzzy doc ABOVE the prefix doc —
            // exactly the ranking inversion the ConstantScoreQuery fix prevents (and the mutation
            // that removes it must trip this test).
            for (int i = 0; i < 1000; i++) {
                Document filler = new Document();
                filler.add(new TextField("title", "vertragxyz", Field.Store.YES));
                filler.add(new TextField("content", "filler", Field.Store.YES));
                writer.addDocument(filler);
            }
            Document prefix = new Document();
            prefix.add(new TextField("title", "vertragxyz", Field.Store.YES));
            prefix.add(new TextField("content", "prefix", Field.Store.YES));
            writer.addDocument(prefix);

            // The fuzzy-matching token "vertrog" (1 edit from "vertrag") is RARE: exactly one doc ->
            // very high IDF. It matches ONLY the fuzzy arm. Under plain BM25 fuzzy scoring its high
            // IDF would rank it ABOVE the common prefix hit; the ConstantScoreQuery wrapper prevents
            // that.
            Document fuzzy = new Document();
            fuzzy.add(new TextField("title", "vertrog", Field.Store.YES));
            fuzzy.add(new TextField("content", "fuzzy", Field.Store.YES));
            writer.addDocument(fuzzy);
        }

        Query q = forgivingQuery("vertrag");
        try (DirectoryReader reader = DirectoryReader.open(directory)) {
            IndexSearcher searcher = new IndexSearcher(reader);
            // Compare the two docs' ACTUAL scores directly (not top-N rank position): with 1000+
            // tied prefix docs a rank scan would be brittle. Locate each asserted doc by its stored
            // content marker, then read its query score via explain() — exact and corpus-robust.
            float prefixScore = scoreOfDocWithContent(searcher, q, "prefix");
            float fuzzyScore = scoreOfDocWithContent(searcher, q, "fuzzy");
            Assertions.assertTrue(prefixScore > 0, "the prefix doc must match");
            Assertions.assertTrue(fuzzyScore > 0, "the fuzzy doc must match");
            Assertions.assertTrue(prefixScore > fuzzyScore,
                    "a COMMON prefix hit must score above a RARE fuzzy hit (constant-scored fuzzy arm) — "
                            + "prefixScore=" + prefixScore + " fuzzyScore=" + fuzzyScore);
        }
    }

    /**
     * The query score of the single document whose stored "content" equals the marker, via
     * IndexSearcher.explain — independent of top-N truncation and tie ordering.
     */
    private float scoreOfDocWithContent(IndexSearcher searcher, Query q, String contentMarker) throws Exception {
        org.apache.lucene.index.IndexReader reader = searcher.getIndexReader();
        for (int docId = 0; docId < reader.maxDoc(); docId++) {
            String c = searcher.storedFields().document(docId).get("content");
            if (contentMarker.equals(c)) {
                org.apache.lucene.search.Explanation ex = searcher.explain(q, docId);
                return ex.isMatch() ? (float) ex.getValue().doubleValue() : -1f;
            }
        }
        return -1f;
    }

    @Test
    public void singleCharTrailingTermGetsNoPrefix() throws Exception {
        // A 1-char trailing term must NOT add a PrefixQuery arm (a broad dictionary enumeration).
        // "a" is a StandardAnalyzer stopword, so use a non-stopword 1-char token: "x".
        try (IndexWriter writer = new IndexWriter(directory, new IndexWriterConfig(new StandardAnalyzer()))) {
            Document exact = new Document();
            exact.add(new TextField("title", "x", Field.Store.YES));
            exact.add(new TextField("content", "exact-one-char", Field.Store.YES));
            writer.addDocument(exact);

            // A token that a prefix "x*" WOULD match — it must NOT be returned for the bare 1-char
            // query, proving no prefix arm was added.
            Document prefixOnly = new Document();
            prefixOnly.add(new TextField("title", "xylophone", Field.Store.YES));
            prefixOnly.add(new TextField("content", "prefix-only", Field.Store.YES));
            writer.addDocument(prefixOnly);
        }
        try (DirectoryReader reader = DirectoryReader.open(directory)) {
            IndexSearcher searcher = new IndexSearcher(reader);
            TopDocs topDocs = searcher.search(forgivingQuery("x"), 100);
            boolean prefixOnlySeen = false;
            boolean exactSeen = false;
            for (ScoreDoc sd : topDocs.scoreDocs) {
                String c = searcher.storedFields().document(sd.doc).get("content");
                if ("prefix-only".equals(c)) prefixOnlySeen = true;
                if ("exact-one-char".equals(c)) exactSeen = true;
            }
            Assertions.assertTrue(exactSeen, "an EXACT 1-char match must still be found");
            Assertions.assertFalse(prefixOnlySeen,
                    "a 1-char trailing term must NOT enumerate a prefix (xylophone must not match 'x')");
        }
    }

    @Test
    public void fuzzyGateCountsCodePointsNotUtf16Units() {
        // A 3-code-point string of supplementary-plane characters is 6 UTF-16 units. The gate must
        // count 3 CODE POINTS (fuzzy off, <4), not 6 UTF-16 units (which would be >=4 -> fuzzy ON).
        // Direct method sanity first.
        String threeAstralCodePoints = "😀😁😂"; // 3 emoji = 6 UTF-16 chars
        Assertions.assertEquals(6, threeAstralCodePoints.length(), "sanity: 6 UTF-16 units");
        Assertions.assertEquals(3,
                threeAstralCodePoints.codePointCount(0, threeAstralCodePoints.length()),
                "sanity: 3 code points");
        Assertions.assertEquals(0, LuceneSearchQueryBuilder.fuzzyEdits(3),
                "a 3-code-point count must gate fuzzy off");

        // Call-site behavior: the built query for the 3-emoji term must contain NO FuzzyQuery arm.
        // A WhitespaceAnalyzer preserves the astral token verbatim (no lowercase/stopword drop) so
        // the builder sees the exact 6-UTF-16-unit / 3-code-point term. If the gate mistakenly used
        // String.length() (=6 -> 2 edits) a FuzzyQuery arm would appear; with codePointCount (=3)
        // it must not. This is the mutation-checked assertion: flip length()<->codePointCount at the
        // call site and this fails.
        try (org.apache.lucene.analysis.core.WhitespaceAnalyzer wa =
                     new org.apache.lucene.analysis.core.WhitespaceAnalyzer()) {
            Query built = LuceneSearchQueryBuilder.build(wa, "title", threeAstralCodePoints);
            Assertions.assertFalse(containsFuzzyClause(built),
                    "a 3-code-point (6 UTF-16 unit) term must NOT get a fuzzy arm: " + built);
        }
    }

    /** True if the query tree contains any FuzzyQuery (unwrapping Boost/ConstantScore/Boolean). */
    private boolean containsFuzzyClause(Query q) {
        if (q instanceof org.apache.lucene.search.FuzzyQuery) {
            return true;
        }
        if (q instanceof org.apache.lucene.search.BoostQuery bq) {
            return containsFuzzyClause(bq.getQuery());
        }
        if (q instanceof org.apache.lucene.search.ConstantScoreQuery cq) {
            return containsFuzzyClause(cq.getQuery());
        }
        if (q instanceof BooleanQuery bool) {
            for (BooleanClause clause : bool.clauses()) {
                if (containsFuzzyClause(clause.query())) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Every FuzzyQuery in the tree, in traversal order (unwrapping Boost/ConstantScore/Boolean).
     */
    private List<org.apache.lucene.search.FuzzyQuery> collectFuzzyClauses(Query q) {
        List<org.apache.lucene.search.FuzzyQuery> found = new java.util.ArrayList<>();
        collectFuzzyClauses(q, found);
        return found;
    }

    private void collectFuzzyClauses(Query q, List<org.apache.lucene.search.FuzzyQuery> found) {
        if (q instanceof org.apache.lucene.search.FuzzyQuery fq) {
            found.add(fq);
        } else if (q instanceof org.apache.lucene.search.BoostQuery bq) {
            collectFuzzyClauses(bq.getQuery(), found);
        } else if (q instanceof org.apache.lucene.search.ConstantScoreQuery cq) {
            collectFuzzyClauses(cq.getQuery(), found);
        } else if (q instanceof BooleanQuery bool) {
            for (BooleanClause clause : bool.clauses()) {
                collectFuzzyClauses(clause.query(), found);
            }
        }
    }

    /**
     * QUERY SHAPE (#290): the fuzzy arm of every field carries prefixLength 2.
     *
     * <p>A prefixLength of 0 makes the Levenshtein automaton enumerate the ENTIRE term dictionary of
     * each of the twelve fields - including the full OCR {@code content} dictionary - which is what
     * made a typo'd search cost twenty seconds on a real corpus. Requiring the first two characters
     * to match seeks straight into the dictionary instead. This asserts the shape rather than a
     * timing, so it cannot flake: every field still HAS a fuzzy arm (no field loses forgiveness) and
     * every one of them is bounded.
     */
    @Test
    public void everyFieldFuzzyArmCarriesPrefixLengthTwo() {
        List<org.apache.lucene.search.FuzzyQuery> fuzzyClauses = collectFuzzyClauses(forgivingQuery("vertrag"));

        Assertions.assertEquals(FIELDS.length, fuzzyClauses.size(),
                "every field must still carry exactly one fuzzy arm: " + fuzzyClauses);
        Assertions.assertEquals(new java.util.HashSet<>(List.of(FIELDS)),
                fuzzyClauses.stream().map(fq -> fq.getTerm().field()).collect(java.util.stream.Collectors.toSet()),
                "the fuzzy arms must cover exactly the searched fields");
        for (org.apache.lucene.search.FuzzyQuery fq : fuzzyClauses) {
            Assertions.assertEquals(2, fq.getPrefixLength(),
                    "the fuzzy arm on field '" + fq.getTerm().field() + "' must require a 2-character prefix");
        }
    }

    // ----------------------------------------------------------------------------------------
    // OPERATOR PRESERVATION — an operator-bearing query routes through the stock parser unchanged
    // ----------------------------------------------------------------------------------------

    @Test
    public void operatorOrPreserved() throws Exception {
        index("alpha", "");
        index("beta", "");
        Assertions.assertEquals(hits(stockQuery("alpha | beta")), hits(forgivingQuery("alpha | beta")),
                "OR must behave identically to the stock parser");
        Assertions.assertEquals(2, hits(forgivingQuery("alpha | beta")));
    }

    @Test
    public void operatorNotPreserved() throws Exception {
        index("alpha beta", "");
        index("alpha", "");
        Assertions.assertEquals(hits(stockQuery("alpha -beta")), hits(forgivingQuery("alpha -beta")),
                "NOT must behave identically to the stock parser");
        Assertions.assertEquals(1, hits(forgivingQuery("alpha -beta")));
    }

    @Test
    public void operatorPrecedencePreserved() throws Exception {
        index("alpha beta gamma", "");
        index("gamma", "");
        Assertions.assertEquals(hits(stockQuery("(alpha beta) gamma")), hits(forgivingQuery("(alpha beta) gamma")),
                "precedence grouping must behave identically to the stock parser");
    }

    @Test
    public void operatorExplicitFuzzyPreserved() throws Exception {
        index("hello", "");
        Assertions.assertEquals(hits(stockQuery("hallo~")), hits(forgivingQuery("hallo~")),
                "explicit fuzzy must behave identically to the stock parser");
    }

    @Test
    public void operatorPhrasePreserved() throws Exception {
        index("alpha beta", "");
        index("beta alpha", "");
        Assertions.assertEquals(hits(stockQuery("\"alpha beta\"")), hits(forgivingQuery("\"alpha beta\"")),
                "phrase must behave identically to the stock parser");
        Assertions.assertEquals(1, hits(forgivingQuery("\"alpha beta\"")));
    }

    @Test
    public void operatorWildcardPreserved() throws Exception {
        index("Übungsleitervertrag", "");
        Assertions.assertEquals(hits(stockQuery("Übungsleit*")), hits(forgivingQuery("Übungsleit*")),
                "explicit wildcard must behave identically to the stock parser");
    }

    @Test
    public void operatorDetection() {
        // The routing predicate: any of | + - " * ~ ( ) \ triggers the stock path.
        for (String op : List.of("a | b", "a + b", "a -b", "a \"b\"", "a*", "a~", "(a)", "a\\ b")) {
            Assertions.assertTrue(LuceneSearchQueryBuilder.hasOperator(op), "operator-bearing: " + op);
        }
        for (String plain : List.of("alpha", "alpha beta", "Übungsleit", "a1 b2")) {
            Assertions.assertFalse(LuceneSearchQueryBuilder.hasOperator(plain), "plain: " + plain);
        }
    }

    // ----------------------------------------------------------------------------------------
    // IN-WORD HYPHENS — a '-' inside a token is term content, not an exclusion operator
    // ----------------------------------------------------------------------------------------

    @Test
    public void hyphenIsAnOperatorOnlyInNegationPosition() {
        // SimpleQueryParser reads '-' as exclusion only at the START of a clause: start of the
        // query, or directly after whitespace. Anywhere else it is ordinary term content — the
        // parser itself renders "alpha beta-gamma" as "+alpha +(+beta +gamma)", two required
        // terms and no NOT clause. Routing therefore has to look at the POSITION of the hyphen.
        for (String op : List.of("-alpha", "alpha -beta", "alpha - beta", "alpha -")) {
            Assertions.assertTrue(LuceneSearchQueryBuilder.hasOperator(op), "negation position: " + op);
        }
        for (String plain : List.of("alpha-beta", "alpha-beta-gamma", "alpha- beta",
                "fscompoundbh-1712345678", "invoice fscompoundbh-171234")) {
            Assertions.assertFalse(LuceneSearchQueryBuilder.hasOperator(plain), "in-word hyphen: " + plain);
        }
    }

    @Test
    public void hyphenatedTrailingTokenGetsPrefixExpansion() throws Exception {
        // A multi-token query whose trailing token is a hyphenated identifier must get the same
        // prefix expansion as any other trailing token. The analyzer splits the identifier on the
        // hyphen on BOTH sides (index and query), so the leading fragment is required exactly and
        // the trailing fragment is the one that gets expanded.
        index("invoice fscompoundbh-1712345678", "");
        Assertions.assertEquals(0, hits(stockQuery("invoice fscompoundbh-171234")),
                "baseline: the stock parser requires the trailing fragment verbatim");
        Assertions.assertTrue(hits(forgivingQuery("invoice fscompoundbh-171234")) >= 1,
                "a hyphenated trailing token must be prefix-expanded like any other trailing token");
    }

    @Test
    public void hyphenatedTokenStillRequiresEveryFragment() throws Exception {
        // Prefix expansion must not turn the identifier into a loose match: the complete
        // identifier still matches, a different trailing fragment still does not.
        index("invoice fscompoundbh-1712345678", "");
        Assertions.assertTrue(hits(forgivingQuery("fscompoundbh-1712345678")) >= 1,
                "the complete hyphenated identifier must still match");
        Assertions.assertEquals(0, hits(forgivingQuery("fscompoundbh-1799999999")),
                "a different trailing fragment must NOT match");
    }

    @Test
    public void exclusionStillWorksAlongsideAnInWordHyphen() throws Exception {
        // A genuine exclusion keeps the stock route even when the same query also carries an
        // in-word hyphen: the whitespace-preceded '-' is still an operator.
        index("fscompoundbh-1712345678 gamma", "");
        index("fscompoundbh-1712345678 delta", "");
        Assertions.assertEquals(hits(stockQuery("fscompoundbh-1712345678 -gamma")),
                hits(forgivingQuery("fscompoundbh-1712345678 -gamma")),
                "exclusion must behave identically to the stock parser");
        Assertions.assertEquals(1, hits(forgivingQuery("fscompoundbh-1712345678 -gamma")),
                "the excluded document must be dropped");
    }

    // ----------------------------------------------------------------------------------------
    // NUMBERS — exact (plus the trailing-term prefix), never edit distance
    // ----------------------------------------------------------------------------------------

    @Test
    public void aYearDoesNotMatchTheNeighbouringYear() throws Exception {
        index("Steuererklaerung 2021", "");
        index("Steuererklaerung 2024", "");
        Assertions.assertEquals(1, hits(forgivingQuery("2024")), "2024 must not fuzzy-match 2021");
    }

    @Test
    public void aDecimalAmountDoesNotMatchTheNeighbouringAmount() throws Exception {
        // The standard tokenizer keeps a digit-separator-digit run as ONE token, so 12.50 is a
        // single term, and so are the comma and the thousands-grouped forms.
        index("Betrag 12.60", "");
        index("Betrag 12,51", "");
        index("Betrag 1.234,57", "");
        index("Betrag 12.50 und 12,50 und 1.234,56", "");
        Assertions.assertEquals(1, hits(forgivingQuery("12.50")), "12.50 must not fuzzy-match 12.60");
        Assertions.assertEquals(1, hits(forgivingQuery("12,50")), "12,50 must not fuzzy-match 12,51");
        Assertions.assertEquals(1, hits(forgivingQuery("1.234,56")), "1.234,56 must not fuzzy-match 1.234,57");
    }

    @Test
    public void aHyphenatedYearMonthIsHeldToItsYear() throws Exception {
        // 2024-01 is two tokens, 2024 and 01: the leading number used to fuzzy-match 2023.
        index("Kontoauszug 2023-01", "");
        index("Kontoauszug 2024-01", "");
        Assertions.assertEquals(1, hits(forgivingQuery("2024-01")), "2024-01 must not match 2023-01");
    }

    @Test
    public void aPrefixedInvoiceNumberIsHeldToItsNumber() throws Exception {
        // INV-2024 is two tokens, inv and 2024: the number part used to fuzzy-match INV-2023.
        index("Rechnung INV-2023", "");
        index("Rechnung INV-2024", "");
        Assertions.assertEquals(1, hits(forgivingQuery("INV-2024")), "INV-2024 must not match INV-2023");
    }

    @Test
    public void aMixedAlphanumericTokenKeepsItsFuzzyArm() throws Exception {
        // 2024a is one token that is not a number; it keeps exactly the tolerance it had.
        index("Anlage 2024b", "");
        Assertions.assertEquals(1, hits(forgivingQuery("2024a")),
                "a mixed letter-digit token keeps its one-edit fuzzy match");
    }

    @Test
    public void aSingleDigitMatchesOnlyThatDigit() throws Exception {
        index("Seite 7", "");
        index("Seite 8", "");
        index("Seite 70", "");
        Assertions.assertEquals(1, hits(forgivingQuery("7")),
                "a single digit gets neither prefix nor fuzzy: only the 7 itself");
    }

    @Test
    public void aTrailingNumberKeepsItsPrefixArm() throws Exception {
        index("Beleg 2024.03.15", "");
        index("Beleg 2023.03.15", "");
        Assertions.assertEquals(1, hits(forgivingQuery("2024")),
                "a trailing number still finds the longer number it starts, and only that one");
    }

    @Test
    public void numericTermShapes() {
        Assertions.assertTrue(LuceneSearchQueryBuilder.isNumericTerm("2024"));
        Assertions.assertTrue(LuceneSearchQueryBuilder.isNumericTerm("7"));
        Assertions.assertTrue(LuceneSearchQueryBuilder.isNumericTerm("12.50"));
        Assertions.assertTrue(LuceneSearchQueryBuilder.isNumericTerm("12,50"));
        Assertions.assertTrue(LuceneSearchQueryBuilder.isNumericTerm("1.234,56"));
        Assertions.assertTrue(LuceneSearchQueryBuilder.isNumericTerm("\u0662\u0660\u0662\u0664"),
                "a year in Arabic-Indic digits is a number too");
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm(""));
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm("2024a"));
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm("a2024"));
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm("inv"));
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm("."));
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm("12."));
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm(".5"));
        Assertions.assertFalse(LuceneSearchQueryBuilder.isNumericTerm("12..50"));
    }

    @Test
    public void numericTermBuildsNoFuzzyArm() {
        List<org.apache.lucene.search.FuzzyQuery> fuzzy = new java.util.ArrayList<>();
        collectFuzzyClauses(LuceneSearchQueryBuilder.build(analyzer, "content", "12.50 2024"), fuzzy);
        Assertions.assertTrue(fuzzy.isEmpty(), "no number may carry a fuzzy arm: " + fuzzy);
        collectFuzzyClauses(LuceneSearchQueryBuilder.build(analyzer, "content", "2024 hello"), fuzzy);
        Assertions.assertEquals(1, fuzzy.size(), "the word beside it keeps its own: " + fuzzy);
    }
}
