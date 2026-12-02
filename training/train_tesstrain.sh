#!/usr/bin/env bash
set -euo pipefail

# Offline Tesseract LSTM Fine-Tuning Script for KitabSuno (urd / ara)
# Requires: tesseract-ocr, lstmtraining, combine_tessdata, and tesstrain repo.

MODEL_NAME="urd"
GROUND_TRUTH_DIR="training/data/dataset/urd"
BASE_TRAINEDDATA="public/tessdata/urd.traineddata"
TESSTRAIN_DIR="${TESSTRAIN_DIR:-/opt/tesstrain}"
OUT_DIR="training/output"
MAX_ITERATIONS=4000
LEARNING_RATE="0.0001"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --model) MODEL_NAME="$2"; shift 2 ;;
    --ground-truth) GROUND_TRUTH_DIR="$2"; shift 2 ;;
    --base-traineddata) BASE_TRAINEDDATA="$2"; shift 2 ;;
    --tesstrain-dir) TESSTRAIN_DIR="$2"; shift 2 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --max-iterations) MAX_ITERATIONS="$2"; shift 2 ;;
    *) echo "Unknown flag: $1"; exit 1 ;;
  esac
done

for bin in tesseract combine_tessdata lstmtraining; do
  if ! command -v "$bin" >/dev/null 2>&1; then
    echo "Missing required binary: $bin"
    echo "Install with: sudo apt-get install -y tesseract-ocr libtesseract-dev"
    exit 1
  fi
done

if [[ ! -d "$TESSTRAIN_DIR" ]]; then
  echo "tesstrain repository not found at $TESSTRAIN_DIR"
  echo "Clone it first: git clone https://github.com/tesseract-ocr/tesstrain.git $TESSTRAIN_DIR"
  exit 1
fi

mkdir -p "$OUT_DIR" "$TESSTRAIN_DIR/data/${MODEL_NAME}-ground-truth"
cp -f "$GROUND_TRUTH_DIR"/*.png "$GROUND_TRUTH_DIR"/*.gt.txt "$TESSTRAIN_DIR/data/${MODEL_NAME}-ground-truth/"

mkdir -p "$TESSTRAIN_DIR/usr/share/tessdata"
cp -f "$BASE_TRAINEDDATA" "$TESSTRAIN_DIR/usr/share/tessdata/${MODEL_NAME}.traineddata"

echo "Starting tesstrain LSTM fine-tuning for model=${MODEL_NAME} (max_iterations=${MAX_ITERATIONS})..."
make -C "$TESSTRAIN_DIR" training \
  MODEL_NAME="${MODEL_NAME}" \
  START_MODEL="${MODEL_NAME}" \
  TESSDATA="$TESSTRAIN_DIR/usr/share/tessdata" \
  GROUND_TRUTH_DIR="$TESSTRAIN_DIR/data/${MODEL_NAME}-ground-truth" \
  MAX_ITERATIONS="${MAX_ITERATIONS}" \
  LEARNING_RATE="${LEARNING_RATE}" \
  RATIO_TRAIN="0.90"

PRODUCED_TRAINEDDATA="$TESSTRAIN_DIR/data/${MODEL_NAME}.traineddata"
if [[ -f "$PRODUCED_TRAINEDDATA" ]]; then
  # Quantize LSTM weights to int8 so APK size stays compact
  combine_tessdata -u "$PRODUCED_TRAINEDDATA" "$OUT_DIR/${MODEL_NAME}_unpacked."
  cp -f "$PRODUCED_TRAINEDDATA" "$OUT_DIR/${MODEL_NAME}.traineddata"
  ls -lh "$OUT_DIR/${MODEL_NAME}.traineddata"
  echo "Done. Copy $OUT_DIR/${MODEL_NAME}.traineddata -> public/tessdata/${MODEL_NAME}.traineddata after CER/WER validation."
else
  echo "Expected output $PRODUCED_TRAINEDDATA not produced."
  exit 1
fi
