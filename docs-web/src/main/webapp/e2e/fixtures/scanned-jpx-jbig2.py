#!/usr/bin/env python3
"""Generator for scanned-jpx-jbig2.pdf, the synthetic stand-in for an optimised scanner PDF (#340).

Regenerate (needs Pillow built with OpenJPEG and libtiff; nothing else):

    python3 e2e/fixtures/scanned-jpx-jbig2.py e2e/fixtures/scanned-jpx-jbig2.pdf

Scanner software stores page images as JPEG 2000 (JPXDecode) for the colour layers and JBIG2 or
CCITT G4 for the bitonal ones. pdf.js loads the decoders for those formats from `wasmUrl` at render
time (a WebAssembly module, or the JS fallback beside it), so a viewer that does not serve them
paints such images as nothing and the page stays white without an error. The fixture paints one
solid square per decoder, plus one composed square, on a white 400x100 pt page, so a test can
sample fixed points and tell which decoder ran:

    x  10..90   red     JPX colour image            (openjpeg.wasm)
    x 110..190  blue    JBIG2 stencil mask (MMR)    (jbig2.wasm)
    x 210..290  green   CCITT G4 stencil mask       (jbig2.wasm, its CCITT entry point)
    x 310..390  composed the way Acrobat layers an optimised scan: a yellow JPX background,
                then a purple JPX foreground whose explicit /Mask is a JBIG2 image covering
                only its left half -> purple at x 310..350, yellow showing through at 350..390

The JBIG2 streams are assembled by hand because no JBIG2 encoder is commonly installed: a
JBIG2 generic region may carry MMR (T.6) data, which is the same G4 bitstream libtiff writes
for a TIFF, so G4 encodes feed every bitonal image.
"""
import io
import struct
import sys

from PIL import Image

SIDE = 64


def jpx_solid(rgb: tuple) -> bytes:
    buf = io.BytesIO()
    # Lossless (Pillow's default for JPEG 2000) keeps the decoded colour exact.
    Image.new('RGB', (SIDE, SIDE), rgb).save(buf, 'JPEG2000')
    return buf.getvalue()


def g4(black_columns: int) -> bytes:
    """T.6 data for a SIDE x SIDE bitmap that is black in its first `black_columns` columns."""
    img = Image.new('1', (SIDE, SIDE), 0)
    img.paste(1, (0, 0, black_columns, SIDE))
    buf = io.BytesIO()
    # Pillow writes mode "1" as min-is-black, so pixel value 1 is stored as a 1 bit; T.6 codes
    # 1 bits as black runs, which JBIG2 and CCITTFaxDecode (BlackIs1 false) both treat as paint.
    img.save(buf, 'TIFF', compression='group4')
    tiff = Image.open(io.BytesIO(buf.getvalue()))
    offsets, counts = tiff.tag_v2[273], tiff.tag_v2[279]
    if len(offsets) != 1:
        raise SystemExit('expected a single TIFF strip')
    raw = buf.getvalue()
    return raw[offsets[0]:offsets[0] + counts[0]]


def jbig2_embedded(mmr: bytes) -> bytes:
    """A PDF-embedded JBIG2 stream: page information + one immediate generic region (MMR)."""

    def segment(number: int, seg_type: int, data: bytes) -> bytes:
        # number, flags (type; 1-byte page association), no referred-to segments, page 1, length
        return struct.pack('>IBBBI', number, seg_type, 0, 1, len(data)) + data

    page_info = struct.pack('>IIIIBH', SIDE, SIDE, 0, 0, 0, 0)
    region_info = struct.pack('>IIIIB', SIDE, SIDE, 0, 0, 0)
    generic_flags = b'\x01'  # MMR = 1, so no template / AT pixels follow
    return (
        segment(0, 48, page_info)
        + segment(1, 38, region_info + generic_flags + mmr)
        + segment(2, 49, b'')
    )


def build_pdf() -> bytes:
    solid, left_half = g4(SIDE), g4(SIDE // 2)
    objects = []

    def stream(dict_body: str, data: bytes) -> bytes:
        return f'<< {dict_body} /Length {len(data)} >>\nstream\n'.encode() + data + b'\nendstream'

    def jpx(rgb: tuple, extra: str = '') -> bytes:
        return stream(
            f'/Type /XObject /Subtype /Image /Width {SIDE} /Height {SIDE} '
            f'/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode{extra}', jpx_solid(rgb))

    content = (
        b'q 80 0 0 80 10 10 cm /ImJ Do Q\n'
        b'q 0 0 1 rg 80 0 0 80 110 10 cm /ImB Do Q\n'
        b'q 0 0.6 0 rg 80 0 0 80 210 10 cm /ImC Do Q\n'
        b'q 80 0 0 80 310 10 cm /BgJ Do Q\n'
        b'q 80 0 0 80 310 10 cm /FgJ Do Q\n'
    )
    objects.append(b'<< /Type /Catalog /Pages 2 0 R >>')
    objects.append(b'<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
    objects.append(
        b'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 100] /Contents 4 0 R '
        b'/Resources << /XObject << /ImJ 5 0 R /ImB 6 0 R /ImC 7 0 R /BgJ 8 0 R /FgJ 9 0 R >> >> >>'
    )
    objects.append(stream('', content))
    objects.append(jpx((200, 20, 20)))
    objects.append(stream(
        f'/Type /XObject /Subtype /Image /Width {SIDE} /Height {SIDE} '
        '/ImageMask true /BitsPerComponent 1 /Filter /JBIG2Decode', jbig2_embedded(solid)))
    objects.append(stream(
        f'/Type /XObject /Subtype /Image /Width {SIDE} /Height {SIDE} '
        '/ImageMask true /BitsPerComponent 1 /Filter /CCITTFaxDecode '
        f'/DecodeParms << /K -1 /Columns {SIDE} /Rows {SIDE} >>', solid))
    objects.append(jpx((230, 210, 20)))
    objects.append(jpx((120, 20, 160), ' /Mask 10 0 R'))
    objects.append(stream(
        f'/Type /XObject /Subtype /Image /Width {SIDE} /Height {SIDE} '
        '/ImageMask true /BitsPerComponent 1 /Filter /JBIG2Decode', jbig2_embedded(left_half)))

    out = bytearray(b'%PDF-1.5\n%\xe2\xe3\xcf\xd3\n')
    offsets = []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f'{i} 0 obj\n'.encode() + body + b'\nendobj\n'
    xref = len(out)
    out += f'xref\n0 {len(objects) + 1}\n0000000000 65535 f \n'.encode()
    for off in offsets:
        out += f'{off:010d} 00000 n \n'.encode()
    out += f'trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode()
    return bytes(out)


if __name__ == '__main__':
    with open(sys.argv[1], 'wb') as fh:
        fh.write(build_pdf())
