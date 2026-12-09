"""Replace one page with a raster of the same public PDF page for OCR evaluation."""
import argparse
from io import BytesIO
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdfium2 import PdfDocument
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas


def rasterize_one(source, output, page_number):
    original = source.read_bytes()
    with PdfDocument(original) as pdf:
        if not 1 <= page_number <= len(pdf):
            raise ValueError(f'Page {page_number} is outside the source PDF')
        page = pdf[page_number - 1]
        bitmap = page.render(scale=3)
        try:
            width, height = page.get_size()
            buffer = BytesIO()
            canvas = Canvas(buffer, pagesize=(width, height), invariant=True)
            canvas.drawImage(ImageReader(bitmap.to_pil()), 0, 0, width, height)
            canvas.showPage()
            canvas.save()
        finally:
            bitmap.close()
            page.close()

    reader = PdfReader(BytesIO(original))
    replacement = PdfReader(BytesIO(buffer.getvalue()))
    writer = PdfWriter()
    for index, page in enumerate(reader.pages, start=1):
        writer.add_page(replacement.pages[0] if index == page_number else page)
    with output.open("wb") as file:
        writer.write(file)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("page", type=int)
    args = parser.parse_args()
    rasterize_one(args.source, args.output, args.page)
