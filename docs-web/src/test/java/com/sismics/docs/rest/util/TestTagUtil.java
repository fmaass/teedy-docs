package com.sismics.docs.rest.util;

import com.sismics.docs.core.constant.ConfigType;
import com.sismics.docs.core.dao.ConfigDao;
import com.sismics.docs.core.dao.dto.TagDto;
import com.sismics.docs.rest.BaseTransactionalTest;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Locale;

/**
 * Semantics of a tag search term, as resolved by {@link TagUtil#findByName}.
 *
 * <p>A term resolves in this order:
 * <ol>
 *   <li>a tag whose name equals the term verbatim wins -- so a tag really named {@code Invoice*}
 *       stays reachable by typing it, and the historical "exact wins over its prefix siblings"
 *       behaviour is unchanged;</li>
 *   <li>otherwise an {@code *} anywhere in the term makes the whole term a glob: every {@code *}
 *       stands for any run of characters, the empty run included, and what is left is matched
 *       literally and case-insensitively. Asking explicitly beats the mode, so this holds whatever
 *       TAG_SEARCH_MODE says;</li>
 *   <li>otherwise the configured mode decides (prefix by default, exact when TAG_SEARCH_MODE=EXACT).</li>
 * </ol>
 *
 * <p>A term made of asterisks only has no literal left to match on, so it selects nothing rather
 * than every tag; step 1 is what still makes a tag literally named {@code *} reachable.
 *
 * <p>The class is transactional because TAG_SEARCH_MODE is read through the config table.
 */
public class TestTagUtil extends BaseTransactionalTest {

    private static final String RECHNUNG = "rechnung-id";
    private static final String RECHNUNGSKORREKTUR = "rechnungskorrektur-id";
    private static final String STEUER = "steuer-id";
    private static final String UMSATZSTEUER = "umsatzsteuer-id";
    private static final String SAMPLE = "sample-id";
    private static final String RESAMPLE = "resample-id";
    private static final String SAMPLER = "sampler-id";

    /**
     * Two tags sharing a prefix, plus a hierarchy whose child does NOT share its parent's prefix
     * (the child is reached by the parent link, never by prefix matching).
     */
    private static List<TagDto> tagList() {
        return List.of(
                tag(RECHNUNG, "Rechnung"),
                tag(RECHNUNGSKORREKTUR, "Rechnungskorrektur"),
                tag(STEUER, "Steuer"),
                tag(UMSATZSTEUER, "Umsatzsteuer").setParentId(STEUER)
        );
    }

    /**
     * A name, a name that ends with it, and a name that extends it -- so a glob anchored at the
     * start, at the end, at both or at neither can each be told apart by what it selects. Rechnung
     * and Rechnungskorrektur are in the list as names none of the sample globs may reach.
     */
    private static List<TagDto> globTagList() {
        return List.of(
                tag(RECHNUNG, "Rechnung"),
                tag(RECHNUNGSKORREKTUR, "Rechnungskorrektur"),
                tag(SAMPLE, "Sample"),
                tag(RESAMPLE, "Resample"),
                tag(SAMPLER, "Sampler")
        );
    }

    private static TagDto tag(String id, String name) {
        return new TagDto().setId(id).setName(name);
    }

    private static void assertIds(List<TagDto> actual, String... expectedIds) {
        Assertions.assertEquals(List.of(expectedIds), actual.stream().map(TagDto::getId).toList());
    }

    private static void setExactMatchMode() {
        new ConfigDao().update(ConfigType.TAG_SEARCH_MODE, "EXACT");
    }

    /**
     * A term that is the exact name of a tag resolves to that tag alone, even though a longer
     * sibling shares its prefix.
     */
    @Test
    public void exactNameWinsOverItsPrefixSiblings() {
        assertIds(TagUtil.findByName("Rechnung", tagList()), RECHNUNG);
    }

    /**
     * A term that names no tag exactly falls back to prefix matching.
     */
    @Test
    public void termWithoutAnExactNameFallsBackToPrefix() {
        assertIds(TagUtil.findByName("Rechnun", tagList()), RECHNUNG, RECHNUNGSKORREKTUR);
    }

    /**
     * The trailing wildcard is what makes the prefix siblings reachable again for a term that
     * also happens to be a tag name.
     */
    @Test
    public void trailingWildcardForcesPrefixDespiteAnExactName() {
        assertIds(TagUtil.findByName("Rechnung*", tagList()), RECHNUNG, RECHNUNGSKORREKTUR);
    }

    /**
     * Names are compared case-insensitively, wildcard or not.
     */
    @Test
    public void matchingIgnoresCase() {
        assertIds(TagUtil.findByName("rechnung", tagList()), RECHNUNG);
        assertIds(TagUtil.findByName("rEcHnUnG*", tagList()), RECHNUNG, RECHNUNGSKORREKTUR);
    }

    /**
     * A wildcard on a term with no prefix siblings is harmless: it resolves to the same single tag
     * the bare term would. The child tag is not picked up here -- it does not share the prefix and
     * is added later by the parent-link expansion.
     */
    @Test
    public void wildcardWithoutPrefixSiblingsResolvesToTheSameTag() {
        assertIds(TagUtil.findByName("Steuer", tagList()), STEUER);
        assertIds(TagUtil.findByName("Steuer*", tagList()), STEUER);
    }

    /**
     * A term made only of asterisks carries no literal to match on, so it must select nothing
     * rather than every tag -- however many asterisks are typed.
     */
    @Test
    public void allWildcardTermsSelectNothing() {
        Assertions.assertTrue(TagUtil.findByName("*", tagList()).isEmpty());
        Assertions.assertTrue(TagUtil.findByName("**", tagList()).isEmpty());
        Assertions.assertTrue(TagUtil.findByName("***", tagList()).isEmpty());
    }

    /**
     * The verbatim-name step runs before that rule, so a legacy tag literally named {@code *} is
     * still reachable by typing it -- and only by typing it, since a longer run of asterisks is not
     * its name.
     */
    @Test
    public void aTagNamedWithAsterisksOnlyIsStillReachableByItsOwnName() {
        List<TagDto> tags = List.of(
                tag("star-id", "*"),
                tag(RECHNUNG, "Rechnung")
        );
        assertIds(TagUtil.findByName("*", tags), "star-id");
        Assertions.assertTrue(TagUtil.findByName("**", tags).isEmpty());
    }

    /**
     * An empty term selects nothing.
     */
    @Test
    public void emptyTermSelectsNothing() {
        Assertions.assertTrue(TagUtil.findByName("", tagList()).isEmpty());
    }

    /**
     * TAG_SEARCH_MODE=EXACT still suppresses the prefix fallback for a plain term.
     */
    @Test
    public void exactModeSuppressesThePrefixFallback() {
        setExactMatchMode();
        Assertions.assertTrue(TagUtil.findByName("Rechnun", tagList()).isEmpty());
        assertIds(TagUtil.findByName("Rechnung", tagList()), RECHNUNG);
    }

    /**
     * An explicit wildcard is a per-term ask and outranks TAG_SEARCH_MODE=EXACT.
     */
    @Test
    public void wildcardOverridesExactMode() {
        setExactMatchMode();
        assertIds(TagUtil.findByName("Rechnung*", tagList()), RECHNUNG, RECHNUNGSKORREKTUR);
    }

    /**
     * A tag whose name really ends with an asterisk is matched literally by that name, so such a
     * pre-existing tag stays reachable (the sidebar sends the name verbatim). The wildcard reading
     * only applies when nothing carries the name.
     */
    @Test
    public void aTagNamedWithATrailingAsteriskIsMatchedLiterally() {
        List<TagDto> siblings = List.of(
                tag("invoice-id", "Invoice"),
                tag("correction-id", "InvoiceCorrection")
        );
        List<TagDto> withLiteral = List.of(
                tag("literal-id", "Invoice*"),
                tag("invoice-id", "Invoice"),
                tag("correction-id", "InvoiceCorrection")
        );
        assertIds(TagUtil.findByName("Invoice*", withLiteral), "literal-id");
        // Without the literal tag in the list, the same term is the prefix operator again.
        assertIds(TagUtil.findByName("Invoice*", siblings), "invoice-id", "correction-id");
    }

    /**
     * Case-insensitive matching has to survive the Turkish dotted/dotless I in BOTH directions, so
     * neither a locale-sensitive nor a fixed-locale whole-string fold is enough:
     *
     * <ul>
     *   <li>folding with the JVM's default locale breaks ASCII names on a Turkish host: the ASCII
     *       capital I maps to the DOTLESS lowercase i (U+0131), so a tag named "Invoice" folds to
     *       a name whose first character is U+0131 while the typed "invoice" keeps its ASCII i,
     *       and the two stop matching;</li>
     *   <li>folding with a fixed root locale instead breaks genuinely Turkish names: the dotted
     *       capital I (U+0130) expands to an ASCII i FOLLOWED BY a combining dot above (U+0307),
     *       so a tag named with it folds to nine characters that neither equal nor start with the
     *       typed eight-character "istanbul".</li>
     * </ul>
     *
     * <p>Comparing per character with the JDK's case-insensitive primitives satisfies both, which
     * is what {@code TagUtil} does. The glob cases are asserted here too, because a glob compares
     * its literals at offsets the prefix path never looks at -- the dotted capital I is the FIRST
     * character compared by {@code *istanbul*} and by the anchoring literal of {@code i*stanbul},
     * so a matcher that reached for a whole-string fold would show up here. Every case is asserted
     * together so a regression in one is not hidden behind the failure of another.
     */
    @Test
    public void matchingIsIndependentOfTheDefaultLocale() {
        List<TagDto> tags = List.of(
                tag("invoice-id", "Invoice"),
                tag("correction-id", "InvoiceCorrection"),
                // U+0130 is the Turkish dotted capital I; written as an escape so this file stays
                // pure ASCII and the character under test cannot be lost to a re-encoding.
                tag("istanbul-id", "\u0130stanbul"),
                tag("istanbul-district-id", "\u0130stanbulAnadolu")
        );
        Locale previous = Locale.getDefault();
        try {
            Locale.setDefault(Locale.forLanguageTag("tr-TR"));
            Assertions.assertAll(
                    () -> assertIds(TagUtil.findByName("invoice", tags), "invoice-id"),
                    () -> assertIds(TagUtil.findByName("invoice*", tags), "invoice-id", "correction-id"),
                    () -> assertIds(TagUtil.findByName("istanbul", tags), "istanbul-id"),
                    () -> assertIds(TagUtil.findByName("istanbul*", tags), "istanbul-id", "istanbul-district-id"),
                    () -> assertIds(TagUtil.findByName("*nvoice", tags), "invoice-id"),
                    () -> assertIds(TagUtil.findByName("*invoice*", tags), "invoice-id", "correction-id"),
                    () -> assertIds(TagUtil.findByName("i*voice", tags), "invoice-id"),
                    () -> assertIds(TagUtil.findByName("*istanbul*", tags), "istanbul-id", "istanbul-district-id"),
                    () -> assertIds(TagUtil.findByName("i*stanbul", tags), "istanbul-id")
            );
        } finally {
            Locale.setDefault(previous);
        }
    }

    /**
     * A leading asterisk anchors the term at the END of the name. The run it stands for may be
     * empty, so a name that IS the rest of the term matches too.
     */
    @Test
    public void aLeadingWildcardMatchesAnyEnding() {
        assertIds(TagUtil.findByName("*sample", globTagList()), SAMPLE, RESAMPLE);
    }

    /**
     * Asterisks on both ends anchor nothing: the term has to occur somewhere in the name.
     */
    @Test
    public void wildcardsOnBothEndsMatchAnywhereInTheName() {
        assertIds(TagUtil.findByName("*sample*", globTagList()), SAMPLE, RESAMPLE, SAMPLER);
    }

    /**
     * An asterisk between two literals stands for the run between them, the empty run included.
     */
    @Test
    public void aWildcardInsideATermMatchesTheRunBetweenTheLiterals() {
        assertIds(TagUtil.findByName("sam*ple", globTagList()), SAMPLE);
    }

    /**
     * Several asterisks each match independently, and the literals between them have to occur in
     * the order they were typed.
     */
    @Test
    public void severalWildcardsMatchTheirLiteralsInOrder() {
        assertIds(TagUtil.findByName("*sa*mple*", globTagList()), SAMPLE, RESAMPLE, SAMPLER);
        // Same literals, opposite order: nothing in the list carries "mple" before "sa".
        Assertions.assertTrue(TagUtil.findByName("*mple*sa*", globTagList()).isEmpty());
    }

    /**
     * A tag whose name really contains an asterisk keeps its verbatim precedence, so it is still
     * reachable by its own name; the same term with no such tag behind it reads as a glob.
     */
    @Test
    public void aTagNamedWithAnInteriorAsteriskIsStillMatchedLiterally() {
        List<TagDto> tags = List.of(
                tag("star-id", "In*voice"),
                tag("plain-id", "Invoice")
        );
        assertIds(TagUtil.findByName("In*voice", tags), "star-id");
        assertIds(TagUtil.findByName("In*voice", List.of(tag("plain-id", "Invoice"))), "plain-id");
    }

    /**
     * Consecutive asterisks stand for one run between the same two literals, so doubling one adds
     * nothing.
     */
    @Test
    public void consecutiveWildcardsCollapse() {
        List<TagDto> tags = List.of(
                tag("invoice-id", "Invoice"),
                tag("correction-id", "InvoiceCorrection")
        );
        assertIds(TagUtil.findByName("Invoice**", tags), "invoice-id", "correction-id");
        assertIds(TagUtil.findByName("**Invoice**", tags), "invoice-id", "correction-id");
        assertIds(TagUtil.findByName("In**voice", tags), "invoice-id");
    }

    /**
     * A glob is a per-term ask wherever the asterisk sits, so it outranks TAG_SEARCH_MODE=EXACT
     * exactly as the trailing one does.
     */
    @Test
    public void aGlobOverridesExactMode() {
        setExactMatchMode();
        assertIds(TagUtil.findByName("*sample*", globTagList()), SAMPLE, RESAMPLE, SAMPLER);
        assertIds(TagUtil.findByName("sam*ple", globTagList()), SAMPLE);
    }

    // ---------------------------------------------------------------------------------------
    // Synonyms (#280). A tag's SEARCHABLE NAMES are its name plus every synonym it carries, and
    // each of the three resolution steps above is applied to all of them. Nothing else changes:
    // the term still resolves to TAGS, so a synonym never appears in a result, a facet or a
    // chip — only the tag it belongs to does.
    //
    // The list handed in here is the caller's own ACL-scoped tag list (TagDao.findByCriteria),
    // which is what keeps a synonym from revealing a tag the caller cannot read: an invisible
    // tag is not in the list, so neither are its synonyms.
    // ---------------------------------------------------------------------------------------

    private static final String INSURANCE = "insurance-id";
    private static final String CAR = "car-id";

    private static TagDto tag(String id, String name, String... synonyms) {
        return new TagDto().setId(id).setName(name).setSynonyms(List.of(synonyms));
    }

    private static List<TagDto> synonymTagList() {
        return List.of(
                tag(INSURANCE, "Insurance", "Versicherung", "Assurance"),
                tag(CAR, "Car", "Auto")
        );
    }

    /** The reporter's case: searching a synonym returns the canonical tag. */
    @Test
    public void anExactSynonymResolvesToItsTag() {
        assertIds(TagUtil.findByName("Versicherung", synonymTagList()), INSURANCE);
        assertIds(TagUtil.findByName("Auto", synonymTagList()), CAR);
    }

    /** A synonym is matched with the same case folding a name is. */
    @Test
    public void synonymMatchingIgnoresCase() {
        assertIds(TagUtil.findByName("vErSiChErUnG", synonymTagList()), INSURANCE);
    }

    /** The default prefix mode reaches a synonym exactly as it reaches a name. */
    @Test
    public void aPrefixOfASynonymResolvesToItsTag() {
        assertIds(TagUtil.findByName("Versich", synonymTagList()), INSURANCE);
    }

    /** So does a glob, wherever its asterisks sit. */
    @Test
    public void aGlobMatchesASynonym() {
        assertIds(TagUtil.findByName("*sicher*", synonymTagList()), INSURANCE);
        assertIds(TagUtil.findByName("Ass*", synonymTagList()), INSURANCE);
    }

    /**
     * A tag reached through two of its own names is still ONE tag. Without this the term would
     * put the same id in the criteria twice and the tag would be counted twice everywhere
     * downstream.
     */
    @Test
    public void aTagMatchedByNameAndSynonymAppearsOnce() {
        List<TagDto> tags = List.of(tag(INSURANCE, "Insurance", "Insurances", "Insured"));
        assertIds(TagUtil.findByName("Insur*", tags), INSURANCE);
    }

    /**
     * A name and another tag's synonym that collide. The save-time collision rule refuses to
     * CREATE this state, but it can still arise afterwards — a tag becomes readable through a
     * grant made later, and the two names meet in one caller's list for the first time. The
     * resolution is then the UNION, each tag once: hiding either would silently drop documents
     * the caller is entitled to see, and there is no honest basis for preferring one.
     */
    @Test
    public void aNameAndAForeignSynonymThatCollideBothResolve() {
        List<TagDto> tags = List.of(
                tag(INSURANCE, "Insurance", "Versicherung"),
                tag("other-id", "Versicherung")
        );
        assertIds(TagUtil.findByName("Versicherung", tags), INSURANCE, "other-id");
    }

    /** In EXACT mode a synonym is still exact — it is the PREFIX fallback that is suppressed. */
    @Test
    public void exactModeKeepsExactSynonymsAndDropsTheirPrefixes() {
        setExactMatchMode();
        assertIds(TagUtil.findByName("Versicherung", synonymTagList()), INSURANCE);
        assertIds(TagUtil.findByName("Versich", synonymTagList()));
    }

    /**
     * An exact hit on a synonym wins over a PREFIX hit on a name, the same way an exact name
     * does — otherwise typing a synonym in full would drag in every tag whose name starts with
     * it.
     */
    @Test
    public void anExactSynonymWinsOverPrefixSiblings() {
        List<TagDto> tags = List.of(
                tag(INSURANCE, "Insurance", "Auto"),
                tag(CAR, "Automobile")
        );
        assertIds(TagUtil.findByName("Auto", tags), INSURANCE);
    }

    private static TagDto child(String id, String parentId) {
        return new TagDto().setId(id).setName(id).setParentId(parentId);
    }

    @Test
    public void subtreeCountCountsADocumentOnAParentAndItsChildOnce() {
        List<TagDto> tags = List.of(child("p", null), child("c", "p"), child("g", "c"), child("lonely", null));
        java.util.Map<String, java.util.Set<String>> docs = java.util.Map.of(
                "p", java.util.Set.of("d1"),
                "c", java.util.Set.of("d1", "d2"),
                "g", java.util.Set.of("d3"));

        java.util.Map<String, Long> counts = TagUtil.subtreeDocumentCounts(tags, docs);

        Assertions.assertEquals(3L, counts.get("p"));
        Assertions.assertEquals(3L, counts.get("c"));
        Assertions.assertEquals(1L, counts.get("g"));
        Assertions.assertFalse(counts.containsKey("lonely"), "an unused subtree has no entry");
        Assertions.assertEquals(3, counts.size());
    }

    @Test
    public void subtreeCountIsEmptyWithoutTagsOrDocuments() {
        Assertions.assertTrue(TagUtil.subtreeDocumentCounts(List.of(), java.util.Map.of()).isEmpty());
        Assertions.assertTrue(TagUtil.subtreeDocumentCounts(List.of(child("p", null)), java.util.Map.of()).isEmpty());
    }

    @Test
    public void subtreeCountWalksOnlyTheCallersTags() {
        // "hidden" is not in the caller's list, so its child is not reached through it,
        // exactly as findChildren (the search) does not reach it.
        List<TagDto> tags = List.of(child("p", null), child("orphan", "hidden"));
        java.util.Map<String, java.util.Set<String>> docs = java.util.Map.of(
                "p", java.util.Set.of("d1"),
                "orphan", java.util.Set.of("d2"));

        java.util.Map<String, Long> counts = TagUtil.subtreeDocumentCounts(tags, docs);

        Assertions.assertEquals(1L, counts.get("p"));
        Assertions.assertEquals(1L, counts.get("orphan"));
        Assertions.assertFalse(counts.containsKey("hidden"));
    }

    @Test
    public void subtreeCountSurvivesAParentLoop() {
        List<TagDto> tags = List.of(child("a", "b"), child("b", "a"));
        java.util.Map<String, java.util.Set<String>> docs = java.util.Map.of(
                "a", java.util.Set.of("d1"),
                "b", java.util.Set.of("d1", "d2"));

        java.util.Map<String, Long> counts = Assertions.assertTimeoutPreemptively(
                java.time.Duration.ofSeconds(5), () -> TagUtil.subtreeDocumentCounts(tags, docs));

        Assertions.assertEquals(2L, counts.get("a"));
        Assertions.assertEquals(2L, counts.get("b"));
    }
}
