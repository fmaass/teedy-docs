package com.sismics.docs.core.util.format;

final class PdfPageOcr {
    // A stamp or short header can occupy a line or two on an otherwise scanned page.
    private static final int SPARSE_TEXT_LIMIT = 80;
    // Half a page leaves room for scan margins while excluding typical logos.
    private static final double MIN_IMAGE_COVERAGE = 0.5;
    // One bad character in five suggests broken glyph mapping beyond occasional symbols.
    private static final double MIN_BAD_SHARE = 0.2;

    private PdfPageOcr() {
    }

    static boolean needsOcr(String text, double imageCoverage) {
        int count = 0;
        int bad = 0;
        for (int i = 0; i < text.length();) {
            int c = text.codePointAt(i);
            i += Character.charCount(c);
            if (Character.isWhitespace(c) || Character.isSpaceChar(c)) {
                continue;
            }
            count++;
            int type = Character.getType(c);
            if (c == 0xFFFD || type == Character.PRIVATE_USE || type == Character.UNASSIGNED
                    || type == Character.CONTROL) {
                bad++;
            }
        }
        return (count > 0 && (double) bad / count >= MIN_BAD_SHARE)
                || (count < SPARSE_TEXT_LIMIT && imageCoverage >= MIN_IMAGE_COVERAGE);
    }
}
