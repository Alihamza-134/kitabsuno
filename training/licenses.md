# Training Pipeline Open-Source Licenses

All tools, frameworks, and libraries used by KitabSuno's offline PC/Colab training scripts are free and open source for commercial and non-commercial use:

| Component | License | Usage |
| --- | --- | --- |
| Tesseract OCR & `tesstrain` | Apache-2.0 | LSTM fine-tuning & `traineddata` bundling |
| `tessdata_fast` (`urd`, `ara`, `eng`) | Apache-2.0 | Base LSTM models |
| Noto Fonts (`NotoNastaliqUrdu`, `NotoNaskhArabic`, `Lora`, `Outfit`) | SIL OFL-1.1 | Synthetic ground-truth line rendering |
| Pillow (`PIL`) | HPND (MIT-style) | Image preprocessing & scan degradation |
| NumPy | BSD-3-Clause | Pixel array transforms |
| PyMuPDF (`fitz`) | AGPL-3.0 (PC tooling only — **never** bundled in Android APK) | Optional offline PDF line extraction on training workstation |
| `arabic-reshaper` | MIT | Visual glyph shaping for Pillow rendering |
| `python-bidi` | LGPL-3.0 | RTL display layout for Pillow rendering |
| PyTorch | BSD-3-Clause | Experimental CRNN-CTC recognizer training |
| ONNX & ONNX Runtime | Apache-2.0 / MIT | INT8 ONNX export & desktop inference check |
| RapidFuzz | MIT | Fast token/string similarity |
| tqdm | MPL-2.0 / MIT | CLI progress bars |
