package com.sismics.util.format;

import com.sismics.BaseTest;
import com.sismics.docs.core.util.format.PdfFormatHandler;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.cos.COSDictionary;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.documentinterchange.markedcontent.PDPropertyList;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.apache.pdfbox.pdmodel.graphics.state.RenderingMode;
import org.apache.pdfbox.text.PDFTextStripper;
import org.junit.jupiter.api.Assertions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;

/**
 * Test of {@link PdfFormatHandler}
 *
 * @author bgamard
 */
public class TestPdfFormatHandler extends BaseTest {
    private static final String PICTURE_TEXT = "Declaration of Human Rights";

    @Test
    void stampedScan(@TempDir Path tempDir) throws Exception {
        Path file = tempDir.resolve("stamp.pdf");
        try (PDDocument doc = firstScan()) {
            addText(doc, doc.getPage(0), "Received", false);
            doc.save(file.toFile());
        }
        String content = new PdfFormatHandler().extractContent("eng", file);
        Assertions.assertTrue(content.contains("Received"));
        Assertions.assertTrue(content.contains(PICTURE_TEXT));
    }

    @Test
    void scanBetweenDigitalPages(@TempDir Path tempDir) throws Exception {
        Path file = tempDir.resolve("mixed.pdf");
        try (PDDocument doc = firstScan()) {
            PDPage cover = new PDPage();
            doc.getPages().insertBefore(cover, doc.getPage(0));
            addText(doc, cover, "Cover", false);
            PDPage last = new PDPage();
            doc.addPage(last);
            addText(doc, last, "Appendix", false);
            doc.save(file.toFile());
        }
        String content = new PdfFormatHandler().extractContent("eng", file);
        Assertions.assertTrue(content.contains("Cover"));
        Assertions.assertTrue(content.indexOf("Cover") < content.indexOf(PICTURE_TEXT));
        Assertions.assertTrue(content.indexOf(PICTURE_TEXT) < content.indexOf("Appendix"));
    }

    @Test
    void scanWithUnusableLayer(@TempDir Path tempDir) throws Exception {
        Path file = tempDir.resolve("unusable.pdf");
        try (PDDocument doc = firstScan()) {
            // Enough characters to rule out the sparse-page heuristic.
            addText(doc, doc.getPage(0), "Archive " + "\uFFFD".repeat(150), true);
            doc.save(file.toFile());
        }
        try (PDDocument doc = Loader.loadPDF(file.toFile())) {
            Assertions.assertTrue(new PDFTextStripper().getText(doc).contains("\uFFFD".repeat(150)));
        }
        String content = new PdfFormatHandler().extractContent("eng", file);
        Assertions.assertTrue(content.contains("Archive"));
        Assertions.assertTrue(content.contains(PICTURE_TEXT));
    }

    @Test
    void ocrFailurePreservesTextButFailsOnTextlessPdf(@TempDir Path tempDir) throws Exception {
        Path scan = tempDir.resolve("scan.pdf");
        Path stamped = tempDir.resolve("stamp.pdf");
        try (PDDocument doc = firstScan()) {
            doc.save(scan.toFile());
            addText(doc, doc.getPage(0), "Received", false);
            doc.save(stamped.toFile());
        }
        // A missing language only gives empty stdout. A NUL makes ProcessBuilder.start throw.
        PdfFormatHandler handler = new PdfFormatHandler();
        Assertions.assertThrows(java.io.IOException.class, () -> handler.extractContent("eng\0", scan));
        Assertions.assertEquals(handler.extractContent(null, stamped), handler.extractContent("eng\0", stamped));
    }

    private PDDocument firstScan() throws Exception {
        PDDocument doc = Loader.loadPDF(Path.of(getResource(FILE_PDF_SCANNED).toURI()).toFile());
        while (doc.getNumberOfPages() > 1) {
            doc.removePage(1);
        }
        return doc;
    }

    private void addText(PDDocument doc, PDPage page, String text, boolean hidden) throws Exception {
        try (PDPageContentStream cs = new PDPageContentStream(doc, page,
                PDPageContentStream.AppendMode.APPEND, true, true)) {
            cs.beginText();
            cs.setFont(new PDType1Font(Standard14Fonts.FontName.HELVETICA), 12);
            cs.newLineAtOffset(50, 740);
            if (hidden) {
                // ActualText can represent unmapped glyphs that Helvetica cannot encode.
                COSDictionary properties = new COSDictionary();
                properties.setString(COSName.ACTUAL_TEXT, text);
                cs.beginMarkedContent(COSName.getPDFName("Span"), PDPropertyList.create(properties));
                cs.setRenderingMode(RenderingMode.NEITHER);
                cs.showText("X");
                cs.endMarkedContent();
            } else {
                cs.showText(text);
            }
            cs.endText();
        }
    }

    @Test
    public void testExtractContent(@TempDir Path tempDir) throws Exception {
        Path pdfFile = tempDir.resolve("test.pdf");
        try (PDDocument doc = new PDDocument()) {
            PDPage page = new PDPage();
            doc.addPage(page);
            try (PDPageContentStream cs = new PDPageContentStream(doc, page)) {
                cs.beginText();
                cs.setFont(new PDType1Font(Standard14Fonts.FontName.HELVETICA), 12);
                cs.newLineAtOffset(50, 700);
                cs.showText("The quick brown fox jumps over the lazy dog.");
                cs.newLineAtOffset(0, -20);
                cs.showText("Document management with full-text search.");
                cs.endText();
            }
            doc.save(pdfFile.toFile());
        }

        PdfFormatHandler handler = new PdfFormatHandler();
        String content = handler.extractContent("eng", pdfFile);
        Assertions.assertNotNull(content);
        Assertions.assertTrue(content.contains("quick brown fox"));
        Assertions.assertTrue(content.contains("full-text search"));
    }
}
