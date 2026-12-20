#!/usr/bin/env python3
"""Generator for cjk-not-embedded.pdf, a synthetic PDF whose Japanese font is not in the file.

Regenerate (standard library only):

    python3 e2e/fixtures/cjk-not-embedded.py e2e/fixtures/cjk-not-embedded.pdf

Such a PDF names its font and the predefined CMap its text is encoded with (here 90ms-RKSJ-H, the
Shift-JIS one Windows software writes) and embeds neither. pdf.js fetches the CMap, and the one that
leads on to Unicode (Adobe-Japan1-UCS2), from `cMapUrl` at render time. Without them it gives the
font up and paints nothing for its text. With them it asks the system for the characters.

The white 200x100 pt page holds two characters of 80 pt, each in its own half:

    x  10..90    U+4E09 (three horizontal strokes)
    x 110..190   U+5DDD (three vertical strokes)

Their strokes can be counted, which tells them from the empty box a system without a Japanese font
draws. The font name belongs to no real font, so every system has to substitute it.
"""
import sys

CONTENT = 'BT /F1 80 Tf 10 20 Td <{}> Tj 100 0 Td <{}> Tj ET'.format(
    *(char.encode('cp932').hex().upper() for char in '\u4e09\u5ddd'))

OBJECTS = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R '
    '/Resources << /Font << /F1 5 0 R >> >> >>',
    f'<< /Length {len(CONTENT)} >>\nstream\n{CONTENT}\nendstream',
    '<< /Type /Font /Subtype /Type0 /BaseFont /TeedyFixtureGothic-90ms-RKSJ-H '
    '/Encoding /90ms-RKSJ-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /TeedyFixtureGothic /DW 1000 '
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /FontDescriptor 7 0 R >>',
    '<< /Type /FontDescriptor /FontName /TeedyFixtureGothic /Flags 4 /FontBBox [0 -120 1000 880] '
    '/ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 740 /StemV 80 >>',
]


def build_pdf() -> bytes:
    out = bytearray(b'%PDF-1.5\n%\xe2\xe3\xcf\xd3\n')
    offsets = []
    for i, body in enumerate(OBJECTS, start=1):
        offsets.append(len(out))
        out += f'{i} 0 obj\n{body}\nendobj\n'.encode('ascii')
    xref = len(out)
    out += f'xref\n0 {len(OBJECTS) + 1}\n0000000000 65535 f \n'.encode()
    for off in offsets:
        out += f'{off:010d} 00000 n \n'.encode()
    out += f'trailer\n<< /Size {len(OBJECTS) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    return bytes(out)


if __name__ == '__main__':
    with open(sys.argv[1], 'wb') as fh:
        fh.write(build_pdf())
