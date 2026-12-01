#!/usr/bin/env python3
"""Regenerate the binary fixtures used by src/import tests.
Run: python3 src/import/fixtures/generate.py
The PDFs are hand-assembled (no third-party PDF writer dependency)."""
from pathlib import Path
from io import BytesIO
import zipfile

HERE = Path(__file__).parent
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"


def pdf_bytes(objects: list[bytes], root: int = 1) -> bytes:
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, body in enumerate(objects, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects)+1}\n".encode()
    out += b"0000000000 65535 f \n"
    for off in offsets[1:]:
        out += f"{off:010d} 00000 n \n".encode()
    out += (f"trailer\n<< /Size {len(objects)+1} /Root {root} 0 R >>\nstartxref\n{xref}\n%%EOF\n").encode()
    return bytes(out)


def text_pdf():
    pages, children = [], []
    texts = [
        ["Photosynthesis and plant energy", "Plants convert light energy into chemical energy.", "Chlorophyll absorbs light in the chloroplast."],
        ["Cellular respiration", "Respiration releases energy from glucose.", "It happens in the cytoplasm and mitochondria."],
    ]
    for lines in texts:
        content = ["BT", "/F1 20 Tf", "72 720 Td"]
        for n, line in enumerate(lines):
            content.append(f"({line}) Tj")
            content.append("0 -36 Td" if n < len(lines) - 1 else "")
        content.append("ET")
        stream = "\n".join(x for x in content if x).encode("latin-1")
        pages.append(stream)
    objs = [b"<< /Type /Catalog /Pages 2 0 R >>"]
    kids = " ".join(f"{5+i*2} 0 R" for i in range(len(pages)))
    objs.append(f"<< /Type /Pages /Kids [{kids}] /Count {len(pages)} >>".encode())
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    for i, stream in enumerate(pages):
        objs.append(f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
        objs.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {4+i*2} 0 R >>".encode()
        )
    return pdf_bytes(objs)


def scanned_pdf():
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("RGB", (1200, 420), "white")
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(FONT, 54)
    d.text((50, 90), "Photosynthesis converts light energy", fill="black", font=f)
    d.text((50, 190), "into chemical energy inside chloroplasts.", fill="black", font=f)
    bio = BytesIO(); img.save(bio, "JPEG", quality=88)
    jpg = bio.getvalue()
    content = b"q 612 0 0 214.2 0 288.9 cm /Im0 Do Q"
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(content)} >>\nstream\n".encode() + content + b"\nendstream",
        f"<< /Type /XObject /Subtype /Image /Width 1200 /Height 420 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {len(jpg)} >>\nstream\n".encode() + jpg + b"\nendstream",
    ]
    return pdf_bytes(objs)


def png_image():
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("RGB", (1400, 460), "white")
    d = ImageDraw.Draw(img)
    f = ImageFont.truetype(FONT, 52)
    d.text((60, 110), "The water cycle moves water through", fill="black", font=f)
    d.text((60, 210), "evaporation, condensation and rain.", fill="black", font=f)
    p = HERE / "water-cycle.png"; img.save(p); return p


def zip_write(path, files):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files.items():
            z.writestr(name, data)


def docx():
    ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    def p(text, style=None):
        ppr = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
        return f'<w:p>{ppr}<w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>'
    body = "".join([
        p("Ecosystems Study Notes", "Title"),
        p("Energy flows through ecosystems in one direction."),
        p("Producers capture sunlight", "Heading1"),
        p("Plants and algae are producers. They use photosynthesis."),
        p("Consumers depend on producers", "Heading1"),
        p("Herbivores eat plants and carnivores eat other animals."),
        '<w:tbl><w:tr><w:tc>' + p("Term") + '</w:tc><w:tc>' + p("Meaning") + '</w:tc></w:tr>'
        '<w:tr><w:tc>' + p("Habitat") + '</w:tc><w:tc>' + p("Where an organism lives") + '</w:tc></w:tr></w:tbl>',
        p("Food webs are more realistic than food chains."),
    ])
    doc = f'<?xml version="1.0" encoding="UTF-8"?><w:document {ns}><w:body>{body}</w:body></w:document>'
    files = {
        "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
        "_rels/.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
        "word/document.xml": doc,
    }
    zip_write(HERE / "ecosystems.docx", files)


def pptx():
    ns = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
          'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"')
    def slide(title, bullets):
        paras = "".join(f'<a:p><a:r><a:t>{b}</a:t></a:r></a:p>' for b in bullets)
        return (f'<?xml version="1.0"?><p:sld {ns}><p:cSld><p:spTree>'
                '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
                f'<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>{title}</a:t></a:r></a:p></p:txBody></p:sp>'
                '<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>'
                f'<p:txBody><a:bodyPr/><a:lstStyle/>{paras}</p:txBody></p:sp>'
                '</p:spTree></p:cSld></p:sld>')
    def notes(text):
        return (f'<?xml version="1.0"?><p:notes {ns}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/>'
                '<p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:txBody><a:bodyPr/>'
                f'<a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>')
    slides = {
        1: slide("First slide: Matter", ["Atoms combine into molecules."]),
        2: slide("Second slide: Forces", ["A force changes motion.", "Friction opposes sliding."]),
        3: slide("Third slide: Energy", ["Energy is conserved.", "It changes form."]),
    }
    # presentation order is slide2, slide3, slide1 (not filename order)
    sld_ids = "".join(f'<p:sldId id="{256+i}" r:id="rId{2+i}"/>' for i in range(3))
    pres = (f'<?xml version="1.0"?><p:presentation {ns}><p:sldIdLst>{sld_ids}</p:sldIdLst>'
            '<p:sldSz cx="12192000" cy="6858000"/></p:presentation>')
    pres_rels = ('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                 '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>'
                 '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>'
                 '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>'
                 '</Relationships>')
    files = {
        "[Content_Types].xml": '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
        "_rels/.rels": '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
        "ppt/presentation.xml": pres,
        "ppt/_rels/presentation.xml.rels": pres_rels,
    }
    for n, xml in slides.items():
        files[f"ppt/slides/slide{n}.xml"] = xml
    files["ppt/slides/_rels/slide1.xml.rels"] = ('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>')
    files["ppt/notesSlides/notesSlide1.xml"] = notes("Mention that matter is conserved.")
    zip_write(HERE / "physics.pptx", files)


def legacy():
    (HERE / "legacy.doc").write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 512)
    (HERE / "legacy.ppt").write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 512)


if __name__ == "__main__":
    (HERE / "text.pdf").write_bytes(text_pdf())
    (HERE / "scanned.pdf").write_bytes(scanned_pdf())
    png_image()
    docx(); pptx(); legacy()
    for p in sorted(HERE.iterdir()):
        if p.suffix in {".pdf", ".png", ".docx", ".pptx", ".doc", ".ppt"}:
            print(f"{p.name}\t{p.stat().st_size}")
