import runpy
import unittest
from pathlib import Path

from PIL import Image, ImageDraw

grid = runpy.run_path(str(Path(__file__).with_name("ruled-grid.py")))


class RuledGridTest(unittest.TestCase):
    def test_detects_grid_and_rejects_absent_rules(self):
        image = Image.new("L", (330, 240), "white")
        bbox = (0.1, 0.125, 0.9, 0.875)
        draw = ImageDraw.Draw(image)
        for y in (30, 120, 210):
            draw.line((33, y, 297, y), fill=0, width=1)
        for x in (33, 155, 297):
            draw.line((x, 30, x, 210), fill=0, width=1)
        self.assertEqual(grid["grid_edges"](image, bbox), ([33, 155, 297], [30, 120, 210]))
        draw.rectangle((34, 30, 296, 210), fill=255)
        with self.assertRaisesRegex(ValueError, "Horizontal rules"):
            grid["grid_edges"](image, bbox)

    def test_checks_sign_zero_and_rows_against_independent_ocr(self):
        aligned = "```\nDelta  -4.80  Pending\nSouth         Not measured\nWest  0.00  Cleared\n```"
        cells = [["Delta", "-4.80", "Pending"], ["South", "", "Not measured"], ["West", "0.00", "Cleared"]]
        grid["verify_ocr_rows"](aligned, cells)
        cells[1][1] = "0.00"
        with self.assertRaisesRegex(ValueError, "disagrees"):
            grid["verify_ocr_rows"](aligned, cells)
