#!/usr/bin/env python3
"""
Builds tesstrain-compatible (*.png + *.gt.txt) and manifest.jsonl training datasets
for Urdu (Noto Nastaliq Urdu), Arabic (Noto Naskh Arabic), English (Outfit/Lora),
and exported KitabSuno user correction pairs (`kitabsuno-training-pairs.json`).
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import random
from pathlib import Path
from typing import Iterable, List, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

try:
    import arabic_reshaper  # type: ignore
    from bidi.algorithm import get_display  # type: ignore
except ImportError:
    arabic_reshaper = None
    get_display = None


REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_URDU_FONT = REPO_ROOT / "public" / "fonts" / "NotoNastaliqUrdu.ttf"
DEFAULT_ARABIC_FONT = REPO_ROOT / "public" / "fonts" / "NotoNaskhArabic.ttf"
DEFAULT_LATIN_FONT = REPO_ROOT / "public" / "fonts" / "Lora.ttf"

URDU_CORPUS = [
    "علم حاصل کرنا ہر مسلمان پر فرض ہے۔",
    "کتاب پڑھنا ذہن کو روشن کرتا ہے اور علم میں اضافہ کرتا ہے۔",
    "صبح کے وقت مطالعہ کرنا یادداشت کے لیے نہایت مفید ہے۔",
    "اردو ادب میں شاعری اور نثر دونوں کی اپنی منفرد پہچان ہے۔",
    "محنت اور لگن سے ہر مشکل کام آسان ہو جاتا ہے۔",
    "صبر اور شکر انسان کو کامیابی کی راہ دکھاتے ہیں۔",
    "تاریخ کا مطالعہ ہمیں ماضی کے تجربات سے سکھاتا ہے۔",
    "پاکستان اور برصغیر میں نستعلیق رسم الخط بہت مقبول ہے۔",
    "سائنس اور ٹیکنالوجی نے جدید دنیا کا نقشہ بدل دیا ہے۔",
    "انصاف اور سچائی معاشرتی امن کی بنیاد ہیں۔",
]

ARABIC_CORPUS = [
    "القراءة مفتاح المعرفة وبناء الحضارة.",
    "العلم نور يهدي العقول إلى الحق والصواب.",
    "من جد وجد ومن زرع حصد.",
    "اللغة العربية غنية بالمفردات والبيان.",
    "الصدق منجاة والكذب مهلكة.",
    "طلب العلم فريضة على كل مسلم ومسلمة.",
    "الكتب بستان العقول ومرآة التاريخ.",
    "الحكمة ضالة المؤمن أنى وجدها فهو أحق بها.",
]

ENGLISH_CORPUS = [
    "Offline reading preserves privacy and works anywhere without internet.",
    "Clean typography and accurate line segmentation improve OCR quality.",
    "History teaches lessons that illuminate the path of future generations.",
    "Bilingual books blend Urdu, Arabic, and English terminology seamlessly.",
]


def shape_for_pil(text: str, rtl: bool) -> str:
    if not rtl:
        return text
    if arabic_reshaper is not None and get_display is not None:
        reshaped = arabic_reshaper.reshape(text)
        return get_display(reshaped)
    return text


def apply_scan_degradation(img: Image.Image, rng: random.Random) -> Image.Image:
    arr = np.array(img.convert("L"), dtype=np.float32)

    # Slight paper tone & uneven background illumination
    bg_bias = rng.uniform(-12.0, 8.0)
    arr = np.clip(arr + bg_bias, 0, 255)

    # Optional Gaussian blur simulating 200-250 DPI scanner optics
    out = Image.fromarray(arr.astype(np.uint8), mode="L")
    if rng.random() < 0.45:
        out = out.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.25, 0.75)))

    # Slight rotation (-1.2 to +1.2 deg)
    if rng.random() < 0.6:
        angle = rng.uniform(-1.2, 1.2)
        out = out.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor=255)

    # Mild sensor speckle noise
    arr2 = np.array(out, dtype=np.float32)
    noise_sigma = rng.uniform(2.0, 9.0)
    noise = np.random.default_rng(rng.randint(0, 1_000_000)).normal(0.0, noise_sigma, arr2.shape)
    arr2 = np.clip(arr2 + noise, 0, 255).astype(np.uint8)
    return Image.fromarray(arr2, mode="L")


def render_line_image(
    text: str,
    font: ImageFont.FreeTypeFont,
    rtl: bool,
    rng: random.Random,
    width: int = 1100,
    height: int = 128,
) -> Image.Image:
    img = Image.new("L", (width, height), color=rng.randint(242, 255))
    draw = ImageDraw.Draw(img)
    display_text = shape_for_pil(text, rtl)

    bbox = draw.textbbox((0, 0), display_text, font=font)
    tw = max(1, bbox[2] - bbox[0])
    th = max(1, bbox[3] - bbox[1])

    x = (width - tw - 36) if rtl else 36
    x = max(16, min(x, width - 32))
    y = max(8, (height - th) // 2 - bbox[1])

    ink = rng.randint(12, 48)
    draw.text((x, y), display_text, fill=ink, font=font)
    return apply_scan_degradation(img, rng)


def load_font(path: Path, size: int) -> ImageFont.FreeTypeFont:
    if path.exists():
        return ImageFont.truetype(str(path), size=size)
    return ImageFont.load_default()


def make_synthetic_variations(corpus: List[str], count: int, rng: random.Random) -> Iterable[str]:
    for i in range(count):
        base = corpus[i % len(corpus)]
        if i >= len(corpus) and rng.random() < 0.45:
            words = base.split()
            if len(words) > 4:
                start = rng.randint(0, len(words) - 4)
                end = rng.randint(start + 3, len(words))
                yield " ".join(words[start:end])
                continue
        yield base


def save_sample(
    out_dir: Path,
    stem: str,
    img: Image.Image,
    gt_text: str,
    lang: str,
    source: str,
    manifest_records: List[dict],
) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    png_path = out_dir / f"{stem}.png"
    gt_path = out_dir / f"{stem}.gt.txt"
    img.save(png_path, format="PNG")
    gt_path.write_text(gt_text.strip(), encoding="utf-8")
    manifest_records.append(
        {
            "id": stem,
            "lang": lang,
            "source": source,
            "image": str(png_path),
            "gt": gt_text.strip(),
        }
    )


def ingest_exported_pairs(
    pairs_json: Path,
    out_root: Path,
    manifest_records: List[dict],
) -> Tuple[int, int]:
    if not pairs_json.exists():
        return 0, 0
    payload = json.loads(pairs_json.read_text(encoding="utf-8"))
    pairs = payload.get("pairs", [])
    imported_images = 0
    imported_text_only = 0

    for idx, pair in enumerate(pairs):
        corrected = str(pair.get("correctedText", "")).strip()
        if not corrected:
            continue
        lang = str(pair.get("language") or "urd")[:3].lower()
        if lang.startswith("ur"):
            lang = "urd"
        elif lang.startswith("ar"):
            lang = "ara"
        else:
            lang = "eng"

        data_url = pair.get("imageCropDataUrl")
        if isinstance(data_url, str) and data_url.startswith("data:image/"):
            try:
                _, b64 = data_url.split(",", 1)
                raw = base64.b64decode(b64)
                img = Image.open(io.BytesIO(raw)).convert("L")
                save_sample(
                    out_root / lang,
                    f"app_pair_{idx:05d}",
                    img,
                    corrected.replace("\n", " "),
                    lang,
                    "kitabsuno_app_export",
                    manifest_records,
                )
                imported_images += 1
            except Exception:
                imported_text_only += 1
        else:
            imported_text_only += 1

    return imported_images, imported_text_only


def main() -> None:
    parser = argparse.ArgumentParser(description="Build KitabSuno offline OCR training dataset")
    parser.add_argument("--out", type=Path, default=Path("training/data/dataset"))
    parser.add_argument("--samples-per-lang", type=int, default=200)
    parser.add_argument("--pairs-json", type=Path, default=None)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    rng = random.Random(args.seed)
    manifest: List[dict] = []

    urdu_font = load_font(DEFAULT_URDU_FONT, 36)
    arabic_font = load_font(DEFAULT_ARABIC_FONT, 40)
    latin_font = load_font(DEFAULT_LATIN_FONT, 34)

    for idx, line in enumerate(make_synthetic_variations(URDU_CORPUS, args.samples_per_lang, rng)):
        img = render_line_image(line, urdu_font, rtl=True, rng=rng, height=144)
        save_sample(args.out / "urd", f"syn_urd_{idx:05d}", img, line, "urd", "synthetic_nastaliq", manifest)

    for idx, line in enumerate(make_synthetic_variations(ARABIC_CORPUS, args.samples_per_lang, rng)):
        img = render_line_image(line, arabic_font, rtl=True, rng=rng, height=120)
        save_sample(args.out / "ara", f"syn_ara_{idx:05d}", img, line, "ara", "synthetic_naskh", manifest)

    for idx, line in enumerate(make_synthetic_variations(ENGLISH_CORPUS, max(50, args.samples_per_lang // 2), rng)):
        img = render_line_image(line, latin_font, rtl=False, rng=rng, height=104)
        save_sample(args.out / "eng", f"syn_eng_{idx:05d}", img, line, "eng", "synthetic_latin", manifest)

    imported_img, imported_txt = (0, 0)
    if args.pairs_json is not None:
        imported_img, imported_txt = ingest_exported_pairs(args.pairs_json, args.out, manifest)

    args.out.mkdir(parents=True, exist_ok=True)
    manifest_path = args.out / "manifest.jsonl"
    manifest_path.write_text(
        "\n".join(json.dumps(item, ensure_ascii=False) for item in manifest) + "\n",
        encoding="utf-8",
    )

    print(
        f"Dataset built at {args.out}: total={len(manifest)} samples "
        f"(app image pairs={imported_img}, text-only pairs skipped for raster={imported_txt})."
    )


if __name__ == "__main__":
    main()
