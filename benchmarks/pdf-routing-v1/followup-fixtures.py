"""Generate two independent fixtures for the PDF routing follow-up."""
import argparse
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from pypdfium2 import PdfDocument
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

WIDTH, HEIGHT = 612, 792
TITLE = "Table 7. Mesh calibration"
HEADER = ("Station", "Offset (mm)", "Disposition")


def ledger_page(pdf, title, rows):
    pdf.setFont("Helvetica-Bold", 17)
    pdf.drawString(65, 699, title)
    edges = (65, 225, 365, 547)
    top, row_height = 677, 38
    for x in edges:
        pdf.line(x, top, x, top - row_height * len(rows))
    for index in range(len(rows) + 1):
        y = top - row_height * index
        pdf.line(edges[0], y, edges[-1], y)
    for index, row in enumerate(rows):
        pdf.setFont("Helvetica-Bold" if row == HEADER else "Helvetica", 14)
        for x, value in zip(edges, row):
            pdf.drawString(x + 11, top - row_height * index - 24, value)
    pdf.showPage()


def continuation(output):
    pdf = Canvas(str(output), pagesize=(WIDTH, HEIGHT), invariant=True)
    ledger_page(pdf, TITLE, (HEADER, ("North Gate", "1.80", "Cleared"), ("Pine Yard", "0.00", "Cleared")))
    vector = BytesIO()
    scan = Canvas(vector, pagesize=(WIDTH, HEIGHT), invariant=True)
    ledger_page(scan, TITLE + " (continued)", (("Delta Pier", "-4.80", "Pending"), ("South Mill", "", "Not measured"), ("West Dock", "0.00", "Cleared")))
    scan.save()
    with PdfDocument(vector.getvalue()) as source:
        page = source[0]
        bitmap = page.render(scale=3)
        try:
            pdf.drawImage(ImageReader(bitmap.to_pil()), 0, 0, WIDTH, HEIGHT)
        finally:
            bitmap.close()
            page.close()
    pdf.showPage()
    ledger_page(pdf, "Table 8. Mesh calibration", (("Station", "Shift", "Disposition"), ("Delta Pier", "Night", "Closed"), ("South Mill", "Day", "Cleared")))
    pdf.save()


def inspection_slips(output):
    pdf = Canvas(str(output), pagesize=(WIDTH, HEIGHT), invariant=True)
    pdf.setFont("Helvetica-Bold", 20)
    pdf.drawString(65, 706, "Pump inspection")
    pdf.setFont("Helvetica", 15)
    pdf.drawString(65, 672, "Use the release reference on the scanned slip.")
    slip = Image.new("RGB", (810, 300), "white")
    draw = ImageDraw.Draw(slip)
    draw.rectangle((4, 4, 805, 295), outline="#234064", width=4)
    draw.text((32, 52), "Inspection release", fill="black", font=ImageFont.load_default(size=45))
    draw.text((32, 139), "Reference: Birch Harbor", fill="black", font=ImageFont.load_default(size=42))
    pdf.drawImage(ImageReader(slip), 65, 540, 270, 100)
    pdf.showPage()
    scan = Image.new("RGB", (WIDTH * 3, HEIGHT * 3), "white")
    draw = ImageDraw.Draw(scan)
    draw.text((195, 220), "After-hours service", fill="black", font=ImageFont.load_default(size=67))
    draw.text((195, 360), "Response limit: 53 minutes.", fill="black", font=ImageFont.load_default(size=52))
    pdf.drawImage(ImageReader(scan), 0, 0, WIDTH, HEIGHT)
    pdf.showPage()
    pdf.save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    continuation(output / "scanned-continuation.pdf")
    inspection_slips(output / "inspection-slips.pdf")
