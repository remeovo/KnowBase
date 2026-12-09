"""Review-only recovery of a simple ruled continuation from rendered PDF pages."""
import argparse
import hashlib
import json
import subprocess
import tempfile
from itertools import groupby
from pathlib import Path
from unicodedata import normalize

from PIL import Image


def line_centers(positions):
    groups = [list(group) for _, group in groupby(
        enumerate(positions), lambda pair: pair[1] - pair[0]
    )]
    if any(len(group) > 8 for group in groups):
        raise ValueError("Line is too broad for a verified boundary")
    return [group[len(group) // 2][1] for group in groups]


def grid_edges(image, bbox):
    width, height = image.size
    # Allow for MinerU's normalized coordinates rounding to three decimal places.
    left, top = [max(0, round(v * n) - 8) for v, n in zip(bbox[:2], (width, height))]
    right, bottom = [min(n, round(v * n) + 8) for v, n in zip(bbox[2:], (width, height))]
    pixels = image.load()
    rows = line_centers([
        y for y in range(top, bottom)
        if sum(pixels[x, y] < 165 for x in range(left, right)) >= 0.9 * (right - left)
    ])
    if len(rows) < 3 or len(rows) > 65:
        raise ValueError("Horizontal rules do not bound a supported table")
    cols = line_centers([
        x for x in range(left, right)
        if sum(pixels[x, y] < 165 for y in range(rows[0], rows[-1] + 1))
        >= 0.97 * (rows[-1] - rows[0] + 1)
    ])
    if len(cols) < 3 or len(cols) > 17:
        raise ValueError("Vertical rules do not bound a supported table")
    for y in rows:
        for x in cols:
            if image.crop((x - 1, y - 1, x + 2, y + 2)).getextrema()[0] >= 165:
                raise ValueError("Grid rules do not intersect")
    if any(b - a < 30 for edges in (rows, cols) for a, b in zip(edges, edges[1:])):
        raise ValueError("Grid cell is too small")
    return cols, rows


def recognize_cells(image, cols, rows, ocr):
    with tempfile.TemporaryDirectory() as output:
        path = Path(output) / "cell.png"
        table = []
        for top, bottom in zip(rows, rows[1:]):
            row = []
            for left, right in zip(cols, cols[1:]):
                cell = image.crop((left + 5, top + 5, right - 5, bottom - 5))
                if cell.getextrema()[0] >= 240:
                    row.append("")
                    continue
                cell.save(path)
                result = subprocess.run([ocr, str(path)], capture_output=True, check=True, timeout=30)
                lines = json.loads(result.stdout)["rows"]
                if len(lines) != 1 or not lines[0]["text"].strip():
                    raise ValueError("Ink without a unique OCR reading")
                row.append(lines[0]["text"].strip())
            table.append(row)
    return table


def verify_ocr_rows(aligned, cells):
    def clean(value):
        return " ".join(normalize("NFKC", value).split())

    lines = aligned.strip().splitlines()
    if not lines or lines[0] != "```" or lines[-1] != "```":
        raise ValueError("Expected independent MinerU aligned OCR")
    if [clean(line) for line in lines[1:-1]] != [clean(" ".join(row)) for row in cells]:
        raise ValueError("Per-cell OCR disagrees with MinerU on row text")


def table_block(parsed, number):
    page = next(page for page in parsed["rawBlocks"] if page["page_idx"] + 1 == number)
    targets = [block for block in page["blocks"] if block["type"] == "table"]
    if len(targets) != 1:
        raise ValueError("Expected exactly one table on each neighboring page")
    return targets[0]


def recover(parsed_path, previous, current, previous_png, current_png, ocr):
    parsed_bytes = parsed_path.read_bytes()
    parsed = json.loads(parsed_bytes)
    retry = parsed.get("retry") or {}
    if not retry.get("applied") or previous + 1 != current or current not in retry.get("pages", []):
        raise ValueError("Expected a retried page adjacent to its header")
    first = table_block(parsed, previous)
    continued = table_block(parsed, current)
    with Image.open(previous_png) as previous_image, Image.open(current_png) as current_image:
        image = current_image.convert("L")
        first_x, _ = grid_edges(previous_image.convert("L"), first["bbox"])
        x_edges, y_edges = grid_edges(image, continued["bbox"])
        if len(first_x) != len(x_edges) or any(
            abs(a / previous_image.width - b / image.width) > 0.006
            for a, b in zip(first_x, x_edges)
        ):
            raise ValueError("Page grids do not have compatible column boundaries")
        cells = recognize_cells(image, x_edges, y_edges, ocr)
    verify_ocr_rows(continued["content"], cells)
    return {
        "page": current,
        "previousPage": previous,
        "repairedResultSha256": hashlib.sha256(parsed_bytes).hexdigest(),
        "pageImageSha256": hashlib.sha256(current_png.read_bytes()).hexdigest(),
        "headerImageSha256": hashlib.sha256(previous_png.read_bytes()).hexdigest(),
        "xEdges": x_edges,
        "yEdges": y_edges,
        "cells": cells,
    }


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("parsed", type=Path)
    cli.add_argument("previous", type=int)
    cli.add_argument("current", type=int)
    cli.add_argument("previous_png", type=Path)
    cli.add_argument("current_png", type=Path)
    cli.add_argument("ocr")
    args = cli.parse_args()
    recovered = recover(
        args.parsed, args.previous, args.current, args.previous_png, args.current_png, args.ocr
    )
    print(json.dumps(recovered, ensure_ascii=False, indent=2))
