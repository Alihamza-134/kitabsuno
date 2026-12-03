import {
  analyzeImagePixelsForOcr,
  type ImageScriptAnalysis,
} from "./ocrImageAnalyzer";

export interface PreprocessOcrOptions {
  metricProfile?: "nastaliq" | "naskh";
  skipWatermarks?: boolean;
  binarize?: boolean;
  enhanceMode?: "soft_contrast" | "adaptive_binary";
  suppressBoxRules?: boolean;
  cropMargins?: boolean;
  deskew?: boolean;
}

export interface PreprocessOcrResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  analysis: ImageScriptAnalysis;
  skewDeg: number;
  croppedMarginPx: { top: number; bottom: number; left: number; right: number };
  originOffsetPx: { x: number; y: number };
  uncroppedSize: { width: number; height: number };
}

/**
 * Removes long thin straight horizontal divider lines (e.g. footnote separator rules)
 * and straight vertical box-frame borders around callouts without touching curved calligraphy.
 */
function suppressThinStraightRules(
  gray: Uint8Array,
  width: number,
  height: number
): void {
  if (width < 120 || height < 120) return;

  // 1. Horizontal straight rules spanning >= 28% width with <= 6px thickness
  const minHorizRun = Math.max(80, Math.round(width * 0.28));
  const horizRows: number[] = [];
  for (let y = 2; y < height - 2; y++) {
    const off = y * width;
    let run = 0;
    let maxRun = 0;
    for (let x = 0; x < width; x++) {
      if (gray[off + x] < 165) {
        run++;
        if (run > maxRun) maxRun = run;
      } else {
        run = 0;
      }
    }
    if (maxRun >= minHorizRun) {
      horizRows.push(y);
    }
  }

  let i = 0;
  while (i < horizRows.length) {
    let j = i;
    while (j + 1 < horizRows.length && horizRows[j + 1] <= horizRows[j] + 2) {
      j++;
    }
    const y0 = horizRows[i];
    const y1 = horizRows[j];
    const thickness = y1 - y0 + 1;
    if (thickness <= Math.max(6, Math.round(height * 0.005))) {
      for (let y = Math.max(0, y0 - 1); y <= Math.min(height - 1, y1 + 1); y++) {
        const off = y * width;
        let runStart = -1;
        for (let x = 0; x <= width; x++) {
          const isInk = x < width && gray[off + x] < 185;
          if (isInk && runStart === -1) {
            runStart = x;
          } else if (!isInk && runStart !== -1) {
            if (x - runStart >= minHorizRun * 0.75) {
              gray.fill(255, off + runStart, off + x);
            }
            runStart = -1;
          }
        }
      }
    }
    i = j + 1;
  }

  // 2. Thin straight vertical box borders (tall unbroken vertical run; scales safely with 3-4x upscaling)
  const minVertRun = Math.max(48, Math.round(height * 0.045));
  const halfW = Math.max(4, Math.min(12, Math.round(width * 0.0045)));
  for (let x = halfW + 1; x < width - (halfW + 1); x++) {
    let run = 0;
    let runStart = -1;
    for (let y = 0; y <= height; y++) {
      const isInk = y < height && gray[y * width + x] < 165;
      if (isInk) {
        if (runStart === -1) runStart = y;
        run++;
      } else if (runStart !== -1) {
        if (run >= minVertRun) {
          // Confirm it is an isolated thin line (white gap on at least one horizontal side beyond halfW)
          let leftEmpty = 0;
          let rightEmpty = 0;
          const step = Math.max(1, Math.floor(run / 20));
          let checked = 0;
          for (let sy = runStart; sy < y; sy += step) {
            checked++;
            if (gray[sy * width + x - halfW] >= 205) leftEmpty++;
            if (gray[sy * width + x + halfW] >= 205) rightEmpty++;
          }
          if (checked > 0 && (leftEmpty >= checked * 0.78 || rightEmpty >= checked * 0.78)) {
            for (let sy = runStart; sy < y; sy++) {
              const rowOff = sy * width;
              let lx = x;
              while (lx > x - halfW && gray[rowOff + lx - 1] < 195) lx--;
              let rx = x;
              while (rx < x + halfW && gray[rowOff + rx + 1] < 195) rx++;
              if (rx - lx <= halfW * 2) {
                for (let px = lx; px <= rx; px++) {
                  gray[rowOff + px] = 255;
                }
              }
            }
          }
        }
        run = 0;
        runStart = -1;
      }
    }
  }
}

function applyUnsharpAndSoftContrast(
  src: Uint8Array,
  width: number,
  height: number,
  amount = 0.72
): Uint8Array {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      const c = src[rowOff + x];
      const blur =
        (src[y0 * width + x] +
          src[y1 * width + x] +
          src[rowOff + x0] +
          src[rowOff + x1] +
          2 * c) /
        6;
      const sharpened = Math.max(0, Math.min(255, c + amount * (c - blur)));
      // Crisp-ink tone curve calibrated for Nastaliq nuqta dots & hairlines:
      // deepens faint anti-aliased strokes while keeping clean paper pure white.
      const linear = Math.max(0, Math.min(1, (sharpened - 62) / (214 - 62)));
      const curved = Math.round(Math.pow(linear, 1.42) * 255);
      out[rowOff + x] = sharpened >= 214 ? 255 : curved >= 242 ? 255 : curved;
    }
  }
  return out;
}

/**
 * Pure pixel preprocessing pipeline for ~300 DPI scanned pages:
 * 1) Luminance grayscale + inversion fix for dark-mode scans
 * 2) Script & optional <=6% Latin-only edge strip analysis
 * 3) Shadow/illumination removal via grid background normalization
 * 4) Soft-contrast unsharp enhancement (default, keeps Nastaliq nuqtas intact) OR Bradley-Roth adaptive binary
 * 5) Thin straight horizontal/vertical box-rule suppression
 * 6) Projection-based deskew (-6..+6 deg) + safe 24px quiet zone padding
 */
export function preprocessRgbaForOcr(
  inputRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: PreprocessOcrOptions = {}
): PreprocessOcrResult {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const metricProfile = options.metricProfile || "nastaliq";
  const skipWatermarks = Boolean(options.skipWatermarks);
  const enhanceMode =
    options.enhanceMode ||
    (options.binarize === false ? "soft_contrast" : "adaptive_binary");
  const binarize = enhanceMode === "adaptive_binary";
  const suppressRules = options.suppressBoxRules !== false;
  const doDeskew = options.deskew !== false;
  const doCrop = options.cropMargins !== false;

  const preAnalysis = analyzeImagePixelsForOcr(inputRgba, safeW, safeH);
  const pixelCount = safeW * safeH;
  const lums = new Uint8Array(pixelCount);

  // 1. Grayscale conversion (+ dark background inversion if detected)
  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    let lum = Math.round(
      0.299 * inputRgba[i] + 0.587 * inputRgba[i + 1] + 0.114 * inputRgba[i + 2]
    );
    if (preAnalysis.isDarkBackgroundInverted) {
      lum = 255 - lum;
    }
    lums[p] = lum;
  }

  // Optional <=6% Latin-only edge strip whiteout (OFF by default)
  if (skipWatermarks && preAnalysis.maskedBands.length > 0) {
    for (const band of preAnalysis.maskedBands) {
      const yStart = Math.max(0, Math.floor((band.topPct / 100) * safeH) - 1);
      const maxStripPx = Math.ceil(safeH * 0.065);
      const yEnd = Math.min(
        safeH - 1,
        yStart + Math.min(maxStripPx, Math.ceil((band.heightPct / 100) * safeH) + 2)
      );
      for (let y = yStart; y <= yEnd; y++) {
        lums.fill(255, y * safeW, (y + 1) * safeW);
      }
    }
  }

  // 2. Shadow / uneven illumination removal via coarse background field + division
  const cols = 16;
  const rows = 20;
  const bgGrid = new Float32Array(cols * rows);
  const cellW = Math.max(1, safeW / cols);
  const cellH = Math.max(1, safeH / rows);

  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor(r * cellH);
    const y1 = Math.min(safeH, Math.floor((r + 1) * cellH));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor(c * cellW);
      const x1 = Math.min(safeW, Math.floor((c + 1) * cellW));
      let maxSampleSum = 0;
      let sampleCount = 0;
      for (let y = y0; y < y1; y += 2) {
        const rowOff = y * safeW;
        for (let x = x0; x < x1; x += 2) {
          const v = lums[rowOff + x];
          if (v >= 135) {
            maxSampleSum += v;
            sampleCount++;
          }
        }
      }
      bgGrid[r * cols + c] = sampleCount >= 4 ? maxSampleSum / sampleCount : 245;
    }
  }

  const normalized = new Uint8Array(pixelCount);
  for (let y = 0; y < safeH; y++) {
    const gy = Math.min(rows - 1, Math.floor((y * rows) / safeH));
    const rowOff = y * safeW;
    for (let x = 0; x < safeW; x++) {
      const gx = Math.min(cols - 1, Math.floor((x * cols) / safeW));
      const bg = Math.max(128, bgGrid[gy * cols + gx]);
      const ratio = (lums[rowOff + x] / bg) * 255;
      normalized[rowOff + x] = Math.min(255, Math.max(0, Math.round(ratio)));
    }
  }

  // 3. Contrast & thresholding:
  // soft_contrast preserves anti-aliased Nastaliq nuqta dots & curves;
  // adaptive_binary cleans heavy shadow camera photos.
  let processed: Uint8Array = new Uint8Array(pixelCount);
  if (binarize && safeW >= 32 && safeH >= 32) {
    const stride = safeW + 1;
    const integral = new Float64Array(stride * (safeH + 1));
    for (let y = 1; y <= safeH; y++) {
      let rowSum = 0;
      const srcRow = (y - 1) * safeW;
      const dstRow = y * stride;
      const prevRow = (y - 1) * stride;
      for (let x = 1; x <= safeW; x++) {
        rowSum += normalized[srcRow + x - 1];
        integral[dstRow + x] = integral[prevRow + x] + rowSum;
      }
    }

    const halfWin = Math.max(
      12,
      Math.round(Math.min(safeW, safeH) * (metricProfile === "nastaliq" ? 0.022 : 0.018))
    );
    const sensitivity = metricProfile === "nastaliq" ? 0.12 : 0.14;

    for (let y = 0; y < safeH; y++) {
      const y0 = Math.max(0, y - halfWin);
      const y1 = Math.min(safeH - 1, y + halfWin);
      const r0 = y0 * stride;
      const r1 = (y1 + 1) * stride;
      const rowOff = y * safeW;
      for (let x = 0; x < safeW; x++) {
        const x0 = Math.max(0, x - halfWin);
        const x1 = Math.min(safeW - 1, x + halfWin);
        const count = (y1 - y0 + 1) * (x1 - x0 + 1);
        const sum =
          integral[r1 + x1 + 1] -
          integral[r0 + x1 + 1] -
          integral[r1 + x0] +
          integral[r0 + x0];
        const localMean = sum / count;
        const px = normalized[rowOff + x];
        if (px < localMean * (1 - sensitivity) && px < 218) {
          processed[rowOff + x] = Math.min(90, Math.round(px * 0.45));
        } else {
          processed[rowOff + x] = 255;
        }
      }
    }
  } else {
    processed = applyUnsharpAndSoftContrast(
      normalized,
      safeW,
      safeH,
      metricProfile === "nastaliq" ? 0.72 : 0.55
    );
  }

  if (suppressRules) {
    suppressThinStraightRules(processed, safeW, safeH);
  }

  // 4. Projection-based deskew (-6..+6 deg, 0.5 deg step on downsampled grid)
  let skewDeg = 0;
  if (doDeskew && safeW >= 160 && safeH >= 160) {
    const sampleScale = Math.min(1, 360 / Math.max(safeW, safeH));
    const sw = Math.max(40, Math.round(safeW * sampleScale));
    const sh = Math.max(40, Math.round(safeH * sampleScale));
    const smallBin = new Uint8Array(sw * sh);
    for (let sy = 0; sy < sh; sy++) {
      const oy = Math.min(safeH - 1, Math.floor(sy / sampleScale));
      const sOff = sy * sw;
      const oOff = oy * safeW;
      for (let sx = 0; sx < sw; sx++) {
        const ox = Math.min(safeW - 1, Math.floor(sx / sampleScale));
        smallBin[sOff + sx] = processed[oOff + ox] < 180 ? 1 : 0;
      }
    }
    const cx = sw * 0.5;
    const cy = sh * 0.5;
    let bestScore = -1;
    for (let deg = -6.0; deg <= 6.001; deg += 0.5) {
      const rad = (deg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const rowSums = new Uint32Array(sh);
      for (let y = 0; y < sh; y += 2) {
        const dy = y - cy;
        const rOff = y * sw;
        for (let x = 0; x < sw; x += 2) {
          if (!smallBin[rOff + x]) continue;
          const ry = Math.round(cy - (x - cx) * sin + dy * cos);
          if (ry >= 0 && ry < sh) rowSums[ry]++;
        }
      }
      let score = 0;
      for (let r = 0; r < sh; r++) {
        score += rowSums[r] * rowSums[r];
      }
      if (score > bestScore) {
        bestScore = score;
        skewDeg = deg;
      }
    }

    if (Math.abs(skewDeg) >= 0.75) {
      const rotated = new Uint8Array(pixelCount);
      rotated.fill(255);
      const rad = (-skewDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const cxFull = safeW * 0.5;
      const cyFull = safeH * 0.5;
      for (let y = 0; y < safeH; y++) {
        const dy = y - cyFull;
        const dOff = y * safeW;
        for (let x = 0; x < safeW; x++) {
          const dx = x - cxFull;
          const sx = Math.round(cxFull + dx * cos - dy * sin);
          const sy = Math.round(cyFull + dx * sin + dy * cos);
          if (sx >= 0 && sx < safeW && sy >= 0 && sy < safeH) {
            rotated[dOff + x] = processed[sy * safeW + sx];
          }
        }
      }
      processed = rotated;
    }
  }

  // 5. Safe margin cropping (keeps >=24px quiet margin so diacritics never clip)
  let cropX0 = 0;
  let cropY0 = 0;
  let cropX1 = safeW - 1;
  let cropY1 = safeH - 1;
  if (doCrop && safeW >= 240 && safeH >= 240) {
    let minX = safeW;
    let maxX = -1;
    let minY = safeH;
    let maxY = -1;
    for (let y = 0; y < safeH; y += 2) {
      const rOff = y * safeW;
      for (let x = 0; x < safeW; x += 2) {
        if (processed[rOff + x] < 190) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    const pad = 24;
    if (maxX > minX + 40 && maxY > minY + 40) {
      const candidateX0 = Math.max(0, minX - pad);
      const candidateY0 = Math.max(0, minY - pad);
      const candidateX1 = Math.min(safeW - 1, maxX + pad);
      const candidateY1 = Math.min(safeH - 1, maxY + pad);
      if (candidateX1 - candidateX0 >= 120 && candidateY1 - candidateY0 >= 120) {
        cropX0 = candidateX0;
        cropY0 = candidateY0;
        cropX1 = candidateX1;
        cropY1 = candidateY1;
      }
    }
  }

  const croppedW = cropX1 - cropX0 + 1;
  const croppedH = cropY1 - cropY0 + 1;
  // Guarantee a clean 24px white quiet zone around cropped content so edge lines never touch image borders
  const quietPad = doCrop ? 24 : 0;
  const outW = croppedW + quietPad * 2;
  const outH = croppedH + quietPad * 2;
  const outRgba = new Uint8ClampedArray(outW * outH * 4);
  outRgba.fill(255);
  for (let y = 0; y < croppedH; y++) {
    const srcRow = (cropY0 + y) * safeW + cropX0;
    const dstRow = (y + quietPad) * outW + quietPad;
    for (let x = 0; x < croppedW; x++) {
      const g = processed[srcRow + x];
      const o = (dstRow + x) * 4;
      outRgba[o] = g;
      outRgba[o + 1] = g;
      outRgba[o + 2] = g;
      outRgba[o + 3] = 255;
    }
  }

  // Recompute lineBands & script metrics on the post-deskew, post-crop output buffer
  // so cropLineImagesFromDataUrl slices align 1:1 with the processed image coordinates.
  const postAnalysis = analyzeImagePixelsForOcr(outRgba, outW, outH);
  const analysis: ImageScriptAnalysis = {
    ...postAnalysis,
    detectedImageScript:
      postAnalysis.detectedImageScript !== "unknown"
        ? postAnalysis.detectedImageScript
        : preAnalysis.detectedImageScript,
    arabicScriptScore:
      postAnalysis.detectedImageScript !== "unknown"
        ? postAnalysis.arabicScriptScore
        : preAnalysis.arabicScriptScore,
    latinScriptScore:
      postAnalysis.detectedImageScript !== "unknown"
        ? postAnalysis.latinScriptScore
        : preAnalysis.latinScriptScore,
    isDarkBackgroundInverted: preAnalysis.isDarkBackgroundInverted,
    maskedBands: preAnalysis.maskedBands,
  };

  return {
    rgba: outRgba,
    width: outW,
    height: outH,
    analysis,
    skewDeg,
    croppedMarginPx: {
      top: cropY0,
      bottom: safeH - 1 - cropY1,
      left: cropX0,
      right: safeW - 1 - cropX1,
    },
    originOffsetPx: {
      x: cropX0 - quietPad,
      y: cropY0 - quietPad,
    },
    uncroppedSize: {
      width: safeW,
      height: safeH,
    },
  };
}

// Web Worker message handler
interface WorkerReq {
  id: number;
  buffer: ArrayBuffer;
  width: number;
  height: number;
  options: PreprocessOcrOptions;
}

if (typeof self !== "undefined" && typeof window === "undefined") {
  self.onmessage = (ev: MessageEvent<WorkerReq>) => {
    const { id, buffer, width, height, options } = ev.data;
    try {
      const input = new Uint8ClampedArray(buffer);
      const res = preprocessRgbaForOcr(input, width, height, options);
      const transferBuf = res.rgba.buffer.slice(
        res.rgba.byteOffset,
        res.rgba.byteOffset + res.rgba.byteLength
      );
      (self as unknown as { postMessage: (msg: unknown, transfer?: Transferable[]) => void }).postMessage(
        {
          id,
          ok: true,
          buffer: transferBuf,
          width: res.width,
          height: res.height,
          analysis: res.analysis,
          skewDeg: res.skewDeg,
          croppedMarginPx: res.croppedMarginPx,
          originOffsetPx: res.originOffsetPx,
          uncroppedSize: res.uncroppedSize,
        },
        [transferBuf]
      );
    } catch (err) {
      self.postMessage({
        id,
        ok: false,
        error: err instanceof Error ? err.message : "Preprocess worker error",
      });
    }
  };
}
