"""Generate one deterministic PDF covering four page compositions."""
import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen.canvas import Canvas

WIDTH, HEIGHT = 612, 792


def panel(width, height, lines):
    scale = 3
    image = Image.new("RGB", (width * scale, height * scale), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((42 * scale, 45 * scale, (width - 42) * scale, 51 * scale), fill="#234064")
    for index, line in enumerate(lines):
        font = ImageFont.load_default(size=(24 if index == 0 else 19) * scale)
        draw.text((48 * scale, (72 + index * 50) * scale), line, fill="#161616", font=font)
    return ImageReader(image)


def text_lines(pdf, lines):
    for index, line in enumerate(lines):
        pdf.setFont("Helvetica-Bold" if index == 0 else "Helvetica", 24 if index == 0 else 18)
        pdf.drawString(54, 716 - index * 44, line)


def generate(output):
    output.parent.mkdir(parents=True, exist_ok=True)
    pdf = Canvas(str(output), pagesize=(WIDTH, HEIGHT), invariant=True)

    text_lines(pdf, ("Primary service", "Inspection interval: 27 minutes.", "Record the interval in the service register."))
    pdf.showPage()

    scan = panel(WIDTH, HEIGHT, ("Calibration scan", "Sensor Delta offset: -2.75 mm.", "Retain the sign in the inspection register."))
    pdf.drawImage(scan, 0, 0, WIDTH, HEIGHT)
    pdf.showPage()

    text_lines(pdf, ("Field dispatch", "Dispatch window: 32 minutes.", "Record the release code shown below."))
    attachment = panel(504, 290, ("Scanned release slip", "Release code: Cedar Gate.", "Recorded by the dispatch desk."))
    pdf.drawImage(attachment, 54, 220, 504, 290)
    pdf.showPage()

    scan = panel(WIDTH, HEIGHT, ("Remote service scan", "Remote station limit: 46 minutes.", "Supervisor code: Maple Bridge."))
    pdf.drawImage(scan, 0, 0, WIDTH, HEIGHT)
    # Simulate a partially stale OCR overlay that is searchable but invisible.
    overlay = pdf.beginText(48, 664)
    overlay.setFont("Helvetica", 19)
    overlay.setTextRenderMode(3)
    overlay.setLeading(50)
    overlay.textLine("Remote station limit: 64 minutes.")
    overlay.textLine("Supervisor code: Maple Bridge.")
    pdf.drawText(overlay)
    pdf.showPage()
    pdf.save()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    generate(parser.parse_args().output)
