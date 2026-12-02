#!/usr/bin/env python3
"""
Exports a trained CompactCRNN PyTorch checkpoint to FP32 + INT8 quantized ONNX
alongside vocab.json for lightweight offline inspection / evaluation.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

try:
    import torch
    from onnxruntime.quantization import QuantType, quantize_dynamic  # type: ignore
except ImportError as exc:  # pragma: no cover
    raise SystemExit("PyTorch and onnxruntime are required. Run: pip install torch onnx onnxruntime") from exc

from train_onnx_recognizer import CompactCRNN


def main() -> None:
    parser = argparse.ArgumentParser(description="Export CRNN checkpoint to INT8 quantized ONNX")
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=Path("training/output/kitabsuno_ocr_int8.onnx"))
    args = parser.parse_args()

    ckpt = torch.load(str(args.checkpoint), map_location="cpu")
    vocab = ckpt["vocab"]

    model = CompactCRNN(num_classes=len(vocab))
    model.load_state_dict(ckpt["state_dict"])
    model.eval()

    args.out.parent.mkdir(parents=True, exist_ok=True)
    fp32_path = args.out.with_name(args.out.stem + "_fp32.onnx")

    dummy = torch.zeros(1, 1, 48, 512, dtype=torch.float32)
    torch.onnx.export(
        model,
        dummy,
        str(fp32_path),
        input_names=["image"],
        output_names=["log_probs"],
        dynamic_axes={"image": {0: "batch", 3: "width"}, "log_probs": {0: "batch", 1: "time"}},
        opset_version=17,
    )

    quantize_dynamic(str(fp32_path), str(args.out), weight_type=QuantType.QInt8)
    vocab_path = args.out.with_suffix(".vocab.json")
    vocab_path.write_text(json.dumps(vocab, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"Exported INT8 ONNX model -> {args.out} ({args.out.stat().st_size / 1024:.1f} KB)")
    print(f"Exported vocabulary      -> {vocab_path}")


if __name__ == "__main__":
    main()
