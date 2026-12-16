"""Generate Peek list icon set (PNG + ICO + ICNS).

Design: a rounded translucent card with a tiny checklist, matching the app's
look. Everything is drawn at 1024px and downsampled with LANCZOS so the small
sizes stay crisp.
"""

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent
SIZE = 1024

# Palette mirrors the app's dark theme accent.
CARD_TOP = (46, 51, 62, 255)
CARD_BOTTOM = (28, 31, 38, 255)
ACCENT = (122, 162, 247, 255)
TICK = (250, 251, 255, 255)
BORDER = (255, 255, 255, 26)


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, size - 1, size - 1), radius=radius, fill=255
    )
    return mask


def vertical_gradient(size: int, top, bottom) -> Image.Image:
    grad = Image.new("RGBA", (size, size))
    px = grad.load()
    for y in range(size):
        t = y / max(size - 1, 1)
        row = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(4))
        for x in range(size):
            px[x, y] = row
    return grad


def build() -> Image.Image:
    img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

    # Card body occupying the middle of the canvas with soft padding.
    pad = 96
    card_size = SIZE - pad * 2
    radius = 190

    body = vertical_gradient(card_size, CARD_TOP, CARD_BOTTOM)
    body.putalpha(rounded_mask(card_size, radius))
    img.alpha_composite(body, (pad, pad))

    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle(
        (pad, pad, pad + card_size - 1, pad + card_size - 1),
        radius=radius,
        outline=BORDER,
        width=6,
    )

    # Three list rows: first one checked, the rest pending.
    row_x = pad + 150
    row_h = 132
    start_y = pad + 210
    box = 92

    for index in range(3):
        y = start_y + index * row_h
        checked = index == 0

        # Checkbox
        box_color = ACCENT if checked else (255, 255, 255, 60)
        draw.rounded_rectangle(
            (row_x, y, row_x + box, y + box), radius=26, fill=box_color
        )
        if checked:
            draw.line(
                [
                    (row_x + 22, y + 48),
                    (row_x + 40, y + 68),
                    (row_x + 70, y + 26),
                ],
                fill=TICK,
                width=14,
                joint="curve",
            )

        # Text bar (shorter for the completed row)
        bar_y = y + box // 2 - 16
        bar_w = 300 if checked else 380 - index * 34
        draw.rounded_rectangle(
            (row_x + box + 56, bar_y, row_x + box + 56 + bar_w, bar_y + 32),
            radius=16,
            fill=(255, 255, 255, 70 if checked else 96),
        )

    return img


def main() -> None:
    source = build()
    OUT.mkdir(parents=True, exist_ok=True)

    png_sizes = {
        "32x32.png": 32,
        "128x128.png": 128,
        "128x128@2x.png": 256,
        "icon.png": 512,
        "Square30x30Logo.png": 30,
        "Square44x44Logo.png": 44,
        "Square71x71Logo.png": 71,
        "Square89x89Logo.png": 89,
        "Square107x107Logo.png": 107,
        "Square142x142Logo.png": 142,
        "Square150x150Logo.png": 150,
        "Square284x284Logo.png": 284,
        "Square310x310Logo.png": 310,
        "StoreLogo.png": 50,
    }
    for name, size in png_sizes.items():
        source.resize((size, size), Image.LANCZOS).save(OUT / name)

    # Windows .ico with the sizes Windows actually picks from.
    source.save(
        OUT / "icon.ico",
        format="ICO",
        sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
    )

    # macOS .icns
    source.save(OUT / "icon.icns", format="ICNS")

    print("icons written to", OUT)
    for p in sorted(OUT.iterdir()):
        print(f"  {p.name:26} {p.stat().st_size:>8} bytes")


if __name__ == "__main__":
    main()
