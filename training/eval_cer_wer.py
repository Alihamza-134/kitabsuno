#!/usr/bin/env python3
"""
Computes Character Error Rate (CER) and Word Error Rate (WER) across a validation
manifest.jsonl using local Tesseract CLI (`tesseract --tessdata-dir ...`).
"""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path
from typing import List


def levenshtein(seq_a: List[str], seq_b: List[str]) -> int:
    if len(seq_a) < len(seq_b):
        seq_a, seq_b = seq_b, seq_a
    if not seq_b:
        return len(seq_a)
    prev = list(range(len(seq_b) + 1))
    for i, item_a in enumerate(seq_a, start=1):
        curr = [i]
        for j, item_b in enumerate(seq_b, start=1):
            ins = prev[j] + 1
            dele = curr[j - 1] + 1
            sub = prev[j - 1] + (0 if item_a == item_b else 1)
            curr.append(min(ins, dele, sub))
        prev = curr
    return prev[-1]


def run_tesseract(image_path: Path, tessdata_dir: Path, lang: str) -> str:
    cmd = [
        "tesseract",
        str(image_path),
        "stdout",
        "--tessdata-dir",
        str(tessdata_dir),
        "-l",
        lang,
        "--psm",
        "7",
        "--oem",
        "1",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    return (res.stdout or "").strip()


def main() -> None:
    parser = argparse.ArgumentParser(description="Evaluate CER & WER for Tesseract traineddata models")
    parser.add_argument("--ground-truth", type=Path, required=True)
    parser.add_argument("--tessdata-dir", type=Path, default=Path("public/tessdata"))
    parser.add_argument("--lang", type=str, default="urd")
    parser.add_argument("--limit", type=int, default=100)
    args = parser.parse_args()

    records = [
        json.loads(line)
        for line in args.ground_truth.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    records = [r for r in records if r.get("lang", args.lang) == args.lang][: args.limit]
    if not records:
        raise SystemExit(f"No records found for lang={args.lang} in {args.ground_truth}")

    char_edits = 0
    total_chars = 0
    word_edits = 0
    total_words = 0

    for rec in records:
        gt = rec["gt"].strip()
        pred = run_tesseract(Path(rec["image"]), args.tessdata_dir, args.lang)

        char_edits += levenshtein(list(pred), list(gt))
        total_chars += max(1, len(gt))

        pred_words = pred.split()
        gt_words = gt.split()
        word_edits += levenshtein(pred_words, gt_words)
        total_words += max(1, len(gt_words))

    cer = (char_edits / max(1, total_chars)) * 100.0
    wer = (word_edits / max(1, total_words)) * 100.0
    print(f"Evaluated {len(records)} lines ({args.lang}) -> CER: {cer:.2f}% | WER: {wer:.2f}%")


if __name__ == "__main__":
    main()
