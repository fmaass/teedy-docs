package com.sismics.docs.core.util.format;

import com.sismics.BaseTest;
import com.sismics.docs.BaseTransactionalTest;
import com.sismics.docs.core.constant.ConfigType;
import com.sismics.docs.core.dao.ConfigDao;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.cos.COSDictionary;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDFormContentStream;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.PDPageContentStream;
import org.apache.pdfbox.pdmodel.PDResources;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDType1Font;
import org.apache.pdfbox.pdmodel.font.Standard14Fonts;
import org.apache.pdfbox.pdmodel.graphics.form.PDFormXObject;
import org.apache.pdfbox.pdmodel.graphics.image.LosslessFactory;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.pdfbox.pdmodel.graphics.image.PDInlineImage;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.pdfbox.util.Matrix;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;

import java.awt.image.BufferedImage;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.params.provider.Arguments.arguments;

class TestPdfPageOcr extends BaseTest {
    private final List<Integer> selected = new ArrayList<>();
    private final PdfFormatHandler handler = new PdfFormatHandler() {
        @Override
        String ocrPage(String language, PDFRenderer renderer, int pageIndex) {
            selected.add(pageIndex);
            return "page" + pageIndex;
        }
    };

    static Stream<Arguments> decisions() {
        return Stream.of(
                arguments("", 0, false),
                arguments("", 0.5, true),
                arguments("Stamp", 0.499, false),
                arguments("Stamp", 0.5, true),
                arguments("a".repeat(79) + " \t\n\u00a0", 1, true),
                arguments("a".repeat(80), 1, false),
                arguments("abcde\uFFFD", 0, false),
                arguments("abcd \n\uFFFD", 0, true),
                arguments("abcd\uE000", 0, true),
                arguments("abcd\u0378", 0, true),
                arguments("abcd\u0001", 0, true),
                arguments("abcde\uDB80\uDC00", 0, false),
                arguments("abcd\uDB80\uDC00", 0, true));
    }

    @ParameterizedTest
    @MethodSource("decisions")
    void pageDecision(String text, double coverage, boolean expected) {
        assertEquals(expected, PdfPageOcr.needsOcr(text, coverage));
    }

    @Test
    void digitalPdfIsUnchanged() throws Exception {
        Path path = Path.of(getResource(FILE_PDF).toURI());
        assertEquals(plainText(path), handler.extractContent("eng", path));
        assertEquals(List.of(), selected);
    }

    @Test
    void imageCoverage(@TempDir Path dir) throws Exception {
        Path path = dir.resolve("images.pdf");
        try (PDDocument doc = new PDDocument()) {
            PDImageXObject image = LosslessFactory.createFromImage(doc,
                    new BufferedImage(2, 2, BufferedImage.TYPE_INT_RGB));
            try (PDPageContentStream cs = titlePage(doc)) {
                cs.addRect(0, 0, 100, 100);
                cs.stroke();
            }
            doc.addPage(new PDPage());
            try (PDPageContentStream cs = titlePage(doc)) {
                for (int y = 0; y < 100; y += 25) {
                    cs.drawImage(image, 0, y, 100, 25);
                }
            }
            // The strips on the previous page must not count towards this logo.
            try (PDPageContentStream cs = titlePage(doc)) {
                cs.drawImage(image, 0, 0, 10, 10);
            }
            PDFormXObject form = new PDFormXObject(doc);
            form.setResources(new PDResources());
            form.setBBox(new PDRectangle(1, 1));
            try (PDFormContentStream cs = new PDFormContentStream(form)) {
                cs.drawImage(image, 0, 0, 1, 1);
            }
            try (PDPageContentStream cs = titlePage(doc)) {
                cs.transform(new Matrix(0, 100, -100, 0, 100, 0));
                cs.drawForm(form);
            }
            try (PDPageContentStream cs = titlePage(doc)) {
                COSDictionary params = new COSDictionary();
                params.setInt(COSName.WIDTH, 1);
                params.setInt(COSName.HEIGHT, 1);
                params.setInt(COSName.BITS_PER_COMPONENT, 8);
                params.setItem(COSName.COLORSPACE, COSName.DEVICEGRAY);
                cs.drawImage(new PDInlineImage(params, new byte[]{0}, new PDResources()), 0, 0, 100, 100);
            }
            doc.save(path.toFile());
        }
        handler.extractContent("eng", path);
        assertEquals(List.of(2, 4, 5), selected);
    }

    private PDPageContentStream titlePage(PDDocument doc) throws Exception {
        PDPage page = new PDPage(new PDRectangle(100, 100));
        doc.addPage(page);
        PDPageContentStream cs = new PDPageContentStream(doc, page);
        cs.beginText();
        cs.setFont(new PDType1Font(Standard14Fonts.FontName.HELVETICA), 10);
        cs.newLineAtOffset(10, 80);
        cs.showText("Title");
        cs.endText();
        return cs;
    }

    @Test
    void textlessPdfIncludesBlankPages(@TempDir Path dir) throws Exception {
        Path path = dir.resolve("empty.pdf");
        try (PDDocument doc = new PDDocument()) {
            doc.addPage(new PDPage());
            doc.addPage(new PDPage());
            doc.save(path.toFile());
        }
        assertEquals(" page0 page1", handler.extractContent("eng", path));
        assertEquals(List.of(0, 1), selected);
    }

    @Test
    void noLanguage() throws Exception {
        Path path = Path.of(getResource(FILE_PDF_SCANNED).toURI());
        assertEquals(plainText(path), handler.extractContent(null, path));
        assertEquals(List.of(), selected);
    }

    @Nested
    class Configuration extends BaseTransactionalTest {
        @Test
        void ocrDisabled() throws Exception {
            new ConfigDao().update(ConfigType.OCR_ENABLED, "false");
            Path path = Path.of(getResource(FILE_PDF_SCANNED).toURI());
            assertEquals(plainText(path), handler.extractContent("eng", path));
            assertEquals(List.of(), selected);
        }
    }

    private String plainText(Path path) throws Exception {
        try (PDDocument doc = Loader.loadPDF(path.toFile())) {
            return new PDFTextStripper().getText(doc);
        }
    }
}
