#!/usr/bin/env python3
"""
Extracts cropped line-image + ground-truth pairs directly from digital PDFs
that already possess an embedded Unicode text layer, enabling realistic training
samples with genuine publisher layouts and Nastaliq/Naskh glyph shapes.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import List

try:
    import fitz  # PyMuPDF
except ImportError as exc:  # pragma: no cover
    raise SystemExit("PyMuPDF is required. Run: pip install pymupdf") from exc

from PIL import Image


def extract_pdf_lines(
    pdf_path: Path,
    out_dir: Path,
    lang: str,
    dpi: int,
    max_pages: int,
) -> List[dict]:
    doc = fitz.open(str(pdf_path))
    out_dir.mkdir(parents=True, exist_ok=True)
    zoom = dpi / 72.0
    mat = fitz.Matrix(zoom, zoom)
    records: List[dict] = []

    pages_to_scan = min(len(doc), max_pages)
    line_counter = 0

    for page_idx in range(pages_to_scan):
        page = doc[page_idx]
        text_dict = page.get_text("dict")
        pix = page.get_pixmap(matrix=mat, colorspace=fitz.csGRAY, alpha=False)
        page_img = Image.frombytes("L", [pix.width, pix.height], pix.samples)

        for block in text_dict.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                spans = line.get("spans", [])
                text = "".join(s.get("text", "") for s in spans).strip()
                if len(text) < 4:
                    continue

                x0, y0, x1, y1 = line["bbox"]
                crop_box = (
                    max(0, int(x0 * zoom) - 8),
                    max(0, int(y0 * zoom) - 6),
                    min(page_img.width, int(x1 * zoom) + 8),
                    min(page_img.height, int(y1 * zoom) + 6),
                )
                if crop_box[2] - crop_box[0] < 24 or crop_box[3] - crop_box[1] < 12:
                    continue

                crop = page_img.crop(crop_box)
                stem = f"pdf_{page_idx + 1:04d}_{line_counter:05d}"
                png_path = out_dir / f"{stem}.png"
                gt_path = out_dir / f"{stem}.gt.txt"

                crop.save(png_path, format="PNG")
                gt_path.write_text(text, encoding="utf-8")

                records.append(
                    {
                        "id": stem,
                        "lang": lang,
                        "source": pdf_path.name,
                        "page": page_idx + 1,
                        "image": str(png_path),
                        "gt": text,
                    }
                )
                line_counter += 1

    return records


def main() -> None:
    parser = argparse.ArgumentParser(description="Extract line crops + ground truth from digital PDFs")
    parser.add_argument("--pdf", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=Path("training/data/pdf_lines"))
    parser.add_argument("--lang", type=str, default="urd")
    parser.add_argument("--dpi", type=int, default=220)
    parser.add_argument("--max-pages", type=int, default=40)
    args = parser.parse_args()

    records = extract_pdf_lines(args.pdf, args.out, args.lang, args.dpi, args.max_pages)
    manifest_path = args.out / "manifest.jsonl"
    manifest_path.write_text(
        "\n".join(json.dumps(r, ensure_ascii=False) for r in records) + "\n",
        encoding="utf-8",
    )
    print(f"Extracted {len(records)} line pairs to {args.out}")


if __name__ == "__main__":
    main()
