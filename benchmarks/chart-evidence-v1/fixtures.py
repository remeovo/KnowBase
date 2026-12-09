"""Render the two independent chart fixtures. Gold values refer to the printed labels."""
import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont


def chart(font_path, title, subtitle):
    image = Image.new("RGB", (880, 510), "white")
    draw = ImageDraw.Draw(image)

    def label(position, value, size=24, anchor="lt"):
        draw.text(position, value, fill="#15273b",
                  font=ImageFont.truetype(font_path, size), anchor=anchor)

    label((54, 35), title, 32)
    label((54, 88), subtitle, 21)
    return image, draw, label


def signed(font_path):
    image, draw, label = chart(font_path, "Net adjustments", "Unit: thousand USD")
    colors = {"Baseline": "#1e5e9c", "Current": "#b85726"}
    for index, (series, color) in enumerate(colors.items()):
        x = 440 + index * 185
        draw.rectangle((x, 87, x + 19, 104), fill=color)
        label((x + 28, 86), series, 19)
    draw.line((100, 310, 800, 310), fill="#788799", width=2)
    for category, left, values in [("East", 220, [3, -2.5]), ("West", 540, [0, 4.5])]:
        label((left + 95, 448), category, anchor="mt")
        for index, (value, color) in enumerate(zip(values, colors.values())):
            x = left + index * 110
            tip = int(310 - 32 * value)
            if value:
                draw.rectangle((x, min(tip, 310), x + 80, max(tip, 310)), fill=color)
            label((x + 40, tip + (9 if value < 0 else -29)),
                  f"{value:.1f}", 22, "mt")
    return image


def unknown(font_path):
    image, draw, label = chart(font_path, "Return rates", "Unit: percent")
    draw.line((100, 415, 800, 415), fill="#788799", width=2)
    for category, x, y, value in [("North", 240, 275, "2.5%"), ("South", 550, 206, "")]:
        draw.rectangle((x, y, x + 120, 414), fill="#16658a")
        if value:
            label((x + 60, y - 37), value, anchor="mt")
        label((x + 60, 444), category, anchor="mt")
    return image


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("font")
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True)
    signed(args.font).save(args.output / "signed.png")
    unknown(args.font).save(args.output / "unknown.png")
