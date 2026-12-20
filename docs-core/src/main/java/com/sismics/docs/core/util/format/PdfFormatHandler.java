package com.sismics.docs.core.util.format;

import com.google.common.io.Closer;
import com.sismics.docs.core.constant.ConfigType;
import com.sismics.docs.core.util.ConfigUtil;
import com.sismics.docs.core.util.FileUtil;
import com.sismics.util.mime.MimeType;
import org.apache.pdfbox.Loader;
import org.apache.pdfbox.contentstream.operator.Operator;
import org.apache.pdfbox.contentstream.operator.OperatorName;
import org.apache.pdfbox.cos.COSBase;
import org.apache.pdfbox.cos.COSName;
import org.apache.pdfbox.io.MemoryUsageSetting;
import org.apache.pdfbox.io.RandomAccessReadBuffer;
import org.apache.pdfbox.io.ScratchFile;
import org.apache.pdfbox.multipdf.PDFMergerUtility;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.rendering.ImageType;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.apache.pdfbox.text.PDFTextStripper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.io.InputStream;
import java.io.StringWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * PDF format handler.
 *
 * @author bgamard
 */
public class PdfFormatHandler implements FormatHandler {
    /**
     * Logger.
     */
    private static final Logger log = LoggerFactory.getLogger(PdfFormatHandler.class);

    @Override
    public boolean accept(String mimeType) {
        return mimeType.equals(MimeType.APPLICATION_PDF);
    }

    @Override
    public BufferedImage generateThumbnail(Path file) throws Exception {
        try (InputStream inputStream = Files.newInputStream(file);
             PDDocument pdfDocument = Loader.loadPDF(new RandomAccessReadBuffer(inputStream))) {
            PDFRenderer renderer = new PDFRenderer(pdfDocument);
            return renderer.renderImage(0);
        }
    }

    @Override
    public String extractContent(String language, Path file) throws Exception {
        try (InputStream inputStream = Files.newInputStream(file);
             PDDocument pdfDocument = Loader.loadPDF(new RandomAccessReadBuffer(inputStream))) {
            if (language == null) {
                return new PDFTextStripper().getText(pdfDocument);
            }

            PageStripper stripper = new PageStripper();
            String content = stripper.extract(pdfDocument);
            boolean textless = content.trim().isEmpty();
            if ((!textless && stripper.selected.isEmpty())
                    || !ConfigUtil.getConfigBooleanValue(ConfigType.OCR_ENABLED, true)) {
                return content;
            }

            PDFRenderer renderer = new PDFRenderer(pdfDocument);
            StringBuilder result = new StringBuilder();
            if (textless) {
                // Include even pages without a content stream. A failure must leave the file retryable.
                for (int i = 0; i < pdfDocument.getNumberOfPages(); i++) {
                    result.append(' ').append(ocrPage(language, renderer, i));
                }
                return result.toString();
            }

            int start = 0;
            for (OcrPage page : stripper.selected) {
                // Even a broken layer may contain searchable names or identifiers.
                result.append(content, start, page.end());
                start = page.end();
                try {
                    String recognized = ocrPage(language, renderer, page.index());
                    if (!recognized.isBlank()) {
                        result.append(recognized).append(System.lineSeparator());
                    }
                } catch (Exception e) {
                    // Throwing here would make the listener store null for the entire file.
                    log.warn("OCR failed on PDF page {}, keeping extracted text ({})",
                            page.index() + 1, e.getClass().getSimpleName());
                }
            }
            return result.append(content, start, content.length()).toString();
        }
    }

    String ocrPage(String language, PDFRenderer renderer, int pageIndex) throws Exception {
        BufferedImage image = renderer.renderImageWithDPI(pageIndex, 300, ImageType.GRAY);
        try {
            return FileUtil.ocrFile(language, image);
        } finally {
            image.flush();
        }
    }

    private record OcrPage(int index, int end) {
    }

    // Record insertion points in one pass so PDFBox keeps its original page separators.
    private static final class PageStripper extends PDFTextStripper {
        private final StringWriter text = new StringWriter();
        private final List<OcrPage> selected = new ArrayList<>();
        private int pageStart;
        private double imageArea;

        private String extract(PDDocument document) throws IOException {
            writeText(document, text);
            return text.toString();
        }

        @Override
        protected void processOperator(Operator operator, List<COSBase> operands) throws IOException {
            boolean image = OperatorName.DRAW_OBJECT.equals(operator.getName()) && !operands.isEmpty()
                    && operands.getFirst() instanceof COSName name && getResources().isImageXObject(name);
            if (image || OperatorName.BEGIN_INLINE_IMAGE.equals(operator.getName())) {
                // Images paint a unit square. The determinant includes rotation, shear and enclosing forms.
                imageArea += Math.abs(getGraphicsState().getCurrentTransformationMatrix()
                        .createAffineTransform().getDeterminant());
            }
            super.processOperator(operator, operands);
        }

        @Override
        protected void endPage(PDPage page) {
            PDRectangle box = page.getCropBox();
            double area = (double) box.getWidth() * box.getHeight();
            double coverage = area > 0 ? Math.min(1, imageArea / area) : 0;
            StringBuffer buffer = text.getBuffer();
            if (PdfPageOcr.needsOcr(buffer.substring(pageStart), coverage)) {
                selected.add(new OcrPage(getCurrentPageNo() - 1, buffer.length()));
            }
            pageStart = buffer.length();
            imageArea = 0;
        }
    }

    @Override
    public void appendToPdf(Path file, PDDocument doc, boolean fitImageToPage, int margin, MemoryUsageSetting memUsageSettings, Closer closer) throws Exception {
        PDDocument mergeDoc = Loader.loadPDF(file.toFile(), () -> new ScratchFile(memUsageSettings));
        closer.register(mergeDoc);
        PDFMergerUtility pdfMergerUtility = new PDFMergerUtility();
        pdfMergerUtility.appendDocument(doc, mergeDoc);
    }
}
