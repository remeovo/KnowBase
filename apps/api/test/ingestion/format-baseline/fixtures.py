"""Build the additional synthetic originals used by the format baseline."""

from datetime import datetime
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import argparse
import re

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE
from docx.opc.packuri import PackURI
from docx.opc.part import Part
from openpyxl import Workbook
from PIL import Image, ImageDraw, ImageFont
from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE
from pptx.util import Inches
from reportlab.pdfgen.canvas import Canvas


def write_word(root):
    notes = Document()
    notes.add_heading("巡检规则", level=1)
    paragraph = notes.add_paragraph("常规巡检记录应在当日提交。")
    reference = OxmlElement("w:footnoteReference")
    reference.set(qn("w:id"), "1")
    paragraph.add_run()._r.append(reference)
    xml = (
        '<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>'
        '<w:r><w:t>断网时可在次日上午补交。</w:t></w:r></w:p></w:footnote></w:footnotes>'
    )
    part = Part(
        PackURI("/word/footnotes.xml"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml",
        xml.encode(),
        notes.part.package,
    )
    notes.part.relate_to(part, RELATIONSHIP_TYPE.FOOTNOTES)
    notes.save(root / "inspection.docx")

    warranty = Document()
    warranty.add_heading("返修审批", level=1)
    warranty.add_paragraph("需经质量部确认。")
    warranty.add_heading("例行复检", level=1)
    warranty.add_paragraph("需经维修部确认。")
    warranty.save(root / "warranty.docx")


def write_excel(root):
    book = Workbook()
    book.active.title = "区域甲"
    for sheet in (book.active, book.create_sheet("区域乙")):
        sheet.append(["项目", "金额（元）"])
        sheet.append(["返款调整", None])
        sheet["B2"].number_format = "0.00"
    book["区域甲"]["B2"] = -18.50
    fixed = datetime(2026, 11, 18)
    book.properties.created = book.properties.modified = fixed
    book.save(root / "charge.xlsx")


def write_ppt(root):
    metrics = Presentation()
    slide = metrics.slides.add_slide(metrics.slide_layouts[5])
    slide.shapes.title.text = "季度汇报"
    for name, series, left in [
        ("收入", (22, 35), 0.5),
        ("成本", (16, 20), 5.1),
    ]:
        data = CategoryChartData()
        data.categories = ["第一季度", "第二季度"]
        data.add_series(name, series)
        chart = slide.shapes.add_chart(
            XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(left), Inches(2),
            Inches(4.2), Inches(3.5), data
        ).chart
        chart.has_title = True
        chart.chart_title.text_frame.text = name
        chart.plots[0].has_data_labels = True
    metrics.save(root / "metrics.pptx")

    warehouse = Presentation()
    for name, hours in [("北仓", 48), ("南仓", 72)]:
        slide = warehouse.slides.add_slide(warehouse.slide_layouts[1])
        slide.shapes.title.text = "仓库复核"
        slide.placeholders[1].text = f"{name}须在 {hours} 小时内复核。"
    warehouse.save(root / "warehouse-review.pptx")


def write_image(root, font_path):
    image = Image.new("RGB", (900, 330), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.truetype(str(font_path), 35)
    draw.text((50, 27), "Review delivery", fill="#142035", font=font)
    for title, y, fill in [
        ("Automatic review", 120, "white"), ("Manual review", 210, "#2568ac")
    ]:
        draw.text((52, y), title, fill="#142035", font=font)
        draw.ellipse((450, y, 489, y + 39), fill=fill, outline="#2568ac", width=4)
    image.save(root / "review-mode.png")


def write_pdf(root):
    pdf = Canvas(str(root / "service.pdf"), invariant=1)
    for title, rule in [
        ("General service", "Ordinary response time: 18 minutes."),
        ("Remote station exception", "Remote station response time: 45 minutes."),
    ]:
        pdf.setFont("Helvetica-Bold", 18)
        pdf.drawString(48, 780, title)
        pdf.setFont("Helvetica", 13)
        pdf.drawString(48, 730, rule)
        pdf.showPage()
    pdf.save()


def stable_office_archive(data, suffix):
    with ZipFile(BytesIO(data)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    if suffix == ".xlsx":
        # Spreadsheet writers can insert the current time in the package metadata.
        name = "docProps/core.xml"
        entries[name] = re.sub(
            rb"(<dcterms:(?:created|modified)[^>]*>)[^<]+",
            rb"\g<1>2026-11-18T00:00:00Z",
            entries[name],
        )
    if suffix == ".pptx":
        # A native chart embeds a workbook with its own package metadata.
        for name, content in entries.items():
            if name.startswith("ppt/embeddings/") and name.endswith(".xlsx"):
                entries[name] = stable_office_archive(content, ".xlsx")
    output = BytesIO()
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        for name, content in sorted(entries.items()):
            archive.writestr(
                ZipInfo(name, (2026, 11, 18, 0, 0, 0)),
                content,
                compress_type=ZIP_DEFLATED,
            )
    return output.getvalue()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("font", type=Path)
    args = parser.parse_args()
    args.output.mkdir()
    write_word(args.output)
    write_excel(args.output)
    write_ppt(args.output)
    write_pdf(args.output)
    write_image(args.output, args.font)
    for file in args.output.iterdir():
        if file.suffix in (".docx", ".xlsx", ".pptx"):
            file.write_bytes(stable_office_archive(file.read_bytes(), file.suffix))
