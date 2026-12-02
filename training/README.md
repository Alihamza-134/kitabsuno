# KitabSuno — Offline PC / Google Colab Urdu & Arabic OCR Fine-Tuning Pipeline

This directory contains a **100% open-source, free, offline-capable** training and benchmarking pipeline for improving **Urdu Nastaliq**, **Arabic Naskh**, and **mixed Urdu/Arabic/English** OCR models used by KitabSuno (`com.kitabsuno.app`).

> **Architecture Boundary:** Android phones **never** train neural weights on-device. Instead:
> 1. While reading on Android, whenever you correct a page in **Edit page text**, KitabSuno saves rule pairs locally and builds anonymized page correction pairs.
> 2. In **Voices & Dictionary → Export Training Pairs**, export `kitabsuno-training-pairs.json`.
> 3. Run these scripts on a Linux/Windows/macOS PC (or free Google Colab) to fine-tune `urd.traineddata` / `ara.traineddata` via `tesstrain` (or train an experimental quantized INT8 CRNN-CTC `.onnx` recognizer) and verify CER/WER gains before copying the updated `.traineddata` back into `public/tessdata/`.

---

## Quick Start

### 1. Create Python environment

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r training/requirements.txt
```

For `tesstrain` LSTM fine-tuning on Ubuntu / Debian / Colab:

```bash
sudo apt-get update
sudo apt-get install -y tesseract-ocr libtesseract-dev libleptonica-dev pango1.0-tools make git
git clone https://github.com/tesseract-ocr/tesstrain.git /opt/tesstrain
```

---

### 2. Build Training Dataset (Synthetic Nastaliq/Naskh + App Exported Pairs)

Generate synthetic single-line images rendered with the exact bundled `NotoNastaliqUrdu.ttf` and `NotoNaskhArabic.ttf` fonts (plus realistic scan noise, slight skew, contrast shifts, and optional `kitabsuno-training-pairs.json` exported from the app):

```bash
python3 training/build_dataset.py \
  --out training/data/dataset \
  --samples-per-lang 500 \
  --pairs-json kitabsuno-training-pairs.json
```

If you also have digital PDFs that contain clean selectable text layers (which you want to turn into scanned-style training lines):

```bash
python3 training/extract_pdf_pairs.py \
  --pdf path/to/urdu_book.pdf \
  --out training/data/pdf_lines \
  --max-pages 50 \
  --dpi 220
```

Dataset layout produced (`tesstrain`-ready ground truth pairs):
```text
training/data/dataset/
  urd/
    line_00001.png
    line_00001.gt.txt
    ...
  ara/
    line_00001.png
    line_00001.gt.txt
    ...
  manifest.jsonl
```

---

### 3. Fine-Tune Tesseract LSTM (`urd.traineddata` / `ara.traineddata`)

`train_tesstrain.sh` runs `tesstrain` (`lstmtraining` continuing from KitabSuno's bundled `public/tessdata/urd.traineddata` or `ara.traineddata`) and outputs quantized `--best_or_fast` LSTM `traineddata` ready to drop back into `public/tessdata/`:

```bash
bash training/train_tesstrain.sh \
  --model urd \
  --ground-truth training/data/dataset/urd \
  --base-traineddata public/tessdata/urd.traineddata \
  --max-iterations 4000 \
  --out training/output
```

Verify the resulting model size stays compact (target <= 8–12 MB for mobile APK bundle).

---

### 4. Optional: Experimental CRNN-CTC PyTorch -> INT8 ONNX Recognizer

For teams experimenting beyond Tesseract LSTM with an ultra-compact CTC recognizer:

```bash
python3 training/train_onnx_recognizer.py \
  --manifest training/data/dataset/manifest.jsonl \
  --epochs 15 \
  --out training/output/crnn_checkpoint.pt

python3 training/export_onnx.py \
  --checkpoint training/output/crnn_checkpoint.pt \
  --out training/output/kitabsuno_ocr_int8.onnx
```

---

### 5. Evaluate CER & WER Benchmark

Evaluate predicted `.txt` / `.jsonl` outputs against ground truth before replacing `public/tessdata/*.traineddata`:

```bash
python3 training/eval_cer_wer.py \
  --ground-truth training/data/dataset/manifest.jsonl \
  --tessdata-dir training/output \
  --lang urd
```

Outputs exact **Character Error Rate (CER)**, **Word Error Rate (WER)**, and **Watermark Band Contamination %** across validation lines.
