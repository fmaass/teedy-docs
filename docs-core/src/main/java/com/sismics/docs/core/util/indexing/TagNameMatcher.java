package com.sismics.docs.core.util.indexing;

import com.sismics.docs.core.dao.dto.TagDto;
import org.apache.lucene.analysis.Analyzer;
import org.apache.lucene.document.Document;
import org.apache.lucene.document.Field;
import org.apache.lucene.document.StringField;
import org.apache.lucene.document.TextField;
import org.apache.lucene.index.DirectoryReader;
import org.apache.lucene.index.IndexWriter;
import org.apache.lucene.index.IndexWriterConfig;
import org.apache.lucene.index.StoredFields;
import org.apache.lucene.search.IndexSearcher;
import org.apache.lucene.search.ScoreDoc;
import org.apache.lucene.store.ByteBuffersDirectory;
import org.apache.lucene.store.Directory;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Matches a text query against tag names, with the rules of the indexed text fields.
 *
 * <p>A synonym is a second name of its tag, here as in a {@code tag:} search. Merging tags relies on that: the
 * old names become synonyms of the remaining tag, so that they keep finding the documents.</p>
 *
 * <p>The names are matched per search, over the tags the caller can read, instead of being written into the
 * search index: that index is shared by all users, so a name in it could match, or push another word out of a
 * near-spelling expansion, for somebody who must not learn about the tag. It also leaves nothing to refresh when
 * a tag is renamed, merged, deleted, linked, unlinked or shared, or when its synonyms change.</p>
 */
final class TagNameMatcher {
    private TagNameMatcher() {
    }

    /**
     * Returns the tags with a name or synonym that matches the query. Each name is matched on its own: words
     * spread over two names do not match, and a word excluded by the query only rules out the name it is in.
     *
     * @param analyzer Analyzer of the search index
     * @param searchQuery Text query
     * @param tagDtoList Tags the caller can read
     * @return IDs of the matching tags, each once
     * @throws IOException e
     */
    static List<String> match(Analyzer analyzer, String searchQuery, List<TagDto> tagDtoList) throws IOException {
        if (tagDtoList.isEmpty()) {
            return List.of();
        }
        Set<String> tagIds = new LinkedHashSet<>();
        try (Directory directory = new ByteBuffersDirectory()) {
            try (IndexWriter indexWriter = new IndexWriter(directory, new IndexWriterConfig(analyzer))) {
                for (TagDto tagDto : tagDtoList) {
                    addName(indexWriter, tagDto.getId(), tagDto.getName());
                    for (String synonym : tagDto.getSynonyms()) {
                        addName(indexWriter, tagDto.getId(), synonym);
                    }
                }
            }
            try (DirectoryReader directoryReader = DirectoryReader.open(directory)) {
                IndexSearcher searcher = new IndexSearcher(directoryReader);
                StoredFields storedFields = searcher.storedFields();
                for (ScoreDoc scoreDoc : searcher.search(LuceneSearchQueryBuilder.build(analyzer, "name", searchQuery),
                        directoryReader.numDocs()).scoreDocs) {
                    tagIds.add(storedFields.document(scoreDoc.doc).get("id"));
                }
            }
        }
        return new ArrayList<>(tagIds);
    }

    private static void addName(IndexWriter indexWriter, String tagId, String name) throws IOException {
        Document luceneDocument = new Document();
        luceneDocument.add(new StringField("id", tagId, Field.Store.YES));
        luceneDocument.add(new TextField("name", name, Field.Store.NO));
        indexWriter.addDocument(luceneDocument);
    }
}
