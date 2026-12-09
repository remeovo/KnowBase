"""Inventory original page numbers, native text and visible raster footprints."""
import argparse
import hashlib
import json
from pathlib import Path

from pypdfium2 import PdfDocument, PdfImage


def page_info(page):
    width, height = page.get_size()
    left, bottom, right, top = page.get_bbox()
    raster_fractions = []
    for obj in page.get_objects():
        if isinstance(obj, PdfImage):
            x0, y0, x1, y1 = obj.get_bounds()
            visible_width = max(0, min(right, x1) - max(left, x0))
            visible_height = max(0, min(top, y1) - max(bottom, y0))
            raster_fractions.append(visible_width * visible_height / (width * height))
    text_page = page.get_textpage()
    try:
        text = text_page.get_text_bounded()
    finally:
        text_page.close()
    return {"text": text, "maxRasterFraction": max(raster_fractions, default=0)}


def inspect(path):
    data = path.read_bytes()
    with PdfDocument(data) as pdf:
        pages = []
        for index, page in enumerate(pdf, start=1):
            try:
                pages.append({"page": index, **page_info(page)})
            finally:
                page.close()
    return {"sha256": hashlib.sha256(data).hexdigest(), "pages": pages}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdfs", type=Path, nargs="+")
    args = parser.parse_args()
    print(json.dumps({path.name: inspect(path) for path in args.pdfs}, ensure_ascii=False, indent=2))
