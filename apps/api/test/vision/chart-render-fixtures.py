import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import matplotlib
import vl_convert

matplotlib.use("Agg")
from matplotlib import pyplot


CASES = (
    ("mpl-months", "matplotlib", "development", "plain", ("2024-06", 18)),
    ("vega-iso", "vega-lite", "development", "plain", ("2025-06", 17)),
    ("mpl-two-lines", "matplotlib", "development", "two-lines", None),
    ("vega-irregular", "vega-lite", "development", "irregular", None),
    ("mpl-muted", "matplotlib", "holdout", "muted", ("2024-08", 16)),
    ("vega-report", "vega-lite", "holdout", "report", ("2025-08", 16)),
    ("mpl-log", "matplotlib", "holdout", "log", None),
    ("vega-no-ticks", "vega-lite", "holdout", "no-ticks", None),
    ("vega-two-lines", "vega-lite", "holdout", "two-lines", None),
)


def matplotlib_image(target, variant):
    values = [5, 4, 6, 8, 11, 18, 13, 10, 8, 8]
    muted = variant == "muted"
    if muted:
        values = [10, 7, 6, 8, 8, 10, 12, 16, 9, 8]
    if variant == "log":
        values = [3, 6, 18, 30, 100, 600, 400, 200, 80, 80]
    figure, axes = pyplot.subplots(figsize=(8.6, 4.8), dpi=100)
    try:
        if muted:
            figure.patch.set_facecolor("#faf9f7")
            axes.set_facecolor("#faf9f7")
        figure.subplots_adjust(left=0.14, right=0.968, bottom=0.19, top=0.88)
        axes.set_axisbelow(True)
        axes.grid(axis="y", color="#eae9e6" if muted else "#d9d9d9")
        axes.spines[["top", "right"]].set_visible(False)
        axes.plot(range(10), values, color="#007f75" if muted else "#ad305c", linewidth=2.2)
        if variant == "two-lines":
            axes.plot(range(10), [4, 6, 9, 11, 12, 11, 9, 8, 7, 6], color="#27843b", linewidth=2)
        axes.set_title("Service activity" if muted else "Monthly activity", loc="left", fontsize=16)
        axes.set_xticks(
            range(0, 10, 2), ["Jan 2024", "Mar 2024", "May 2024", "Jul 2024", "Sep 2024"]
        )
        axes.tick_params(axis="both", length=6, labelsize=11, pad=5)
        axes.set_xlim(-0.42, 9.42)
        if variant == "log":
            axes.set_yscale("log")
            axes.minorticks_off()
            axes.set_ylim(1, 1000)
            axes.set_yticks([1, 10, 100, 1000], ["1", "10", "100", "1000"])
        else:
            axes.set_ylim(0, 20)
            axes.set_yticks(range(0, 21, 5))
        figure.savefig(target, dpi=100)
    finally:
        pyplot.close(figure)


def epoch(month):
    return int(datetime(2025, month, 1, tzinfo=timezone.utc).timestamp() * 1000)


def vega_image(target, variant):
    report = variant == "report"
    values = [6, 7, 8, 11, 13, 17, 14, 12, 9, 9]
    if report:
        values = [11, 9, 12, 8, 9, 10, 14, 16, 11, 11]
    records = [
        {"month": epoch(index), "score": value, "series": "A"}
        for index, value in enumerate(values, 1)
    ]
    if variant == "two-lines":
        records += [
            {"month": epoch(index), "score": 22 - value, "series": "B"}
            for index, value in enumerate(values, 1)
        ]
    month_ticks = [1, 3, 5, 8, 9] if variant == "irregular" else [1, 3, 5, 7, 9]
    spec = {
        "$schema": "https://vega.github.io/schema/vega-lite/v5.json",
        "width": 718 if report else 662,
        "height": 342 if report else 318,
        "title": {
            "text": "Team activity" if report else "Monthly activity",
            "anchor": "start",
            "fontSize": 21,
            "offset": 13,
        },
        "background": "#fbf8f3" if report else "white",
        "padding": {"left": 45, "right": 32, "top": 26, "bottom": 36},
        "data": {"values": records},
        "mark": {"type": "line", "color": "#8255bd" if report else "#c14f27", "strokeWidth": 3},
        "encoding": {
            "detail": {"field": "series"},
            "x": {
                "field": "month",
                "type": "temporal",
                "scale": {"type": "utc", "domain": [epoch(1), epoch(10)], "nice": False},
                "axis": {
                    "title": None,
                    "format": "%b %Y" if report else "%Y-%m",
                    "values": [epoch(month) for month in month_ticks],
                    "grid": False,
                    "ticks": variant != "no-ticks",
                    "tickSize": 7,
                    "labelPadding": 7,
                    "labelFontSize": 15,
                },
            },
            "y": {
                "field": "score",
                "type": "quantitative",
                "scale": {"domain": [0, 20], "nice": False},
                "axis": {
                    "title": None,
                    "values": [0, 5, 10, 15, 20],
                    "gridColor": "#ded7cc" if report else "#e6e6e6",
                    "labelFontSize": 15,
                    "labelPadding": 6,
                },
            },
        },
        "config": {"view": {"stroke": None}},
    }
    target.write_bytes(vl_convert.vegalite_to_png(spec, vl_version="5.20"))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    arguments = parser.parse_args()
    arguments.output.mkdir(exist_ok=False)
    samples = []
    for fixture, engine, split, variant, peak in CASES:
        target = arguments.output / f"{fixture}.png"
        renderer = matplotlib_image if engine == "matplotlib" else vega_image
        renderer(target, variant)
        expected = None
        if peak:
            expected = {
                "month": peak[0],
                "value": peak[1],
                "tolerance": 0.35,
                "tail": [f"{peak[0][:4]}-09", f"{peak[0][:4]}-10"] if variant != "muted" else None,
            }
        samples.append(
            {
                "id": fixture,
                "engine": engine,
                "split": split,
                "imageSha256": hashlib.sha256(target.read_bytes()).hexdigest(),
                "expected": expected,
            }
        )
    manifest = {"schema": "month-axis-renderer-fixtures-v1", "samples": samples}
    (arguments.output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")


if __name__ == "__main__":
    main()
