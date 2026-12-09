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
 * Returns footnoteDividerYPx if a lower-page horizontal footnote rule was detected.
 */
function suppressThinStraightRules(
  gray: Uint8Array,
  width: number,
  height: number
): { footnoteDividerYPx?: number } {
  if (width < 120 || height < 120) return {};

  let footnoteDividerYPx: number | undefined;

  // 1. Horizontal straight rules spanning >= 26% width with <= 6px thickness (including top/bottom outer border edges)
  const minHorizRun = Math.max(72, Math.round(width * 0.25));
  const horizRows: number[] = [];
  for (let y = 0; y < height; y++) {
    const off = y * width;
    const isOuterRow = y <= 14 || y >= height - 15;
    const rowDarkThresh = isOuterRow ? 196 : 168;
    let run = 0;
    let maxRun = 0;
    for (let x = 0; x < width; x++) {
      if (gray[off + x] < rowDarkThresh) {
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
    const isOuterEdgeBand = y0 <= 14 || y1 >= height - 15;
    const maxAllowedThick = isOuterEdgeBand
      ? Math.max(8, Math.round(height * 0.008))
      : Math.max(6, Math.round(height * 0.0055));
    if (thickness <= maxAllowedThick) {
      // Detect lower-page footnote separator rule before erasing it
      if (y0 >= height * 0.56 && y1 <= height * 0.935) {
        let inkBelow = 0;
        const scanEnd = Math.min(height - 2, Math.round(height * 0.96));
        for (let sy = y1 + 4; sy <= scanEnd; sy += 2) {
          const sOff = sy * width;
          for (let sx = Math.round(width * 0.08); sx < Math.round(width * 0.92); sx += 3) {
            if (gray[sOff + sx] < 175) {
              inkBelow++;
              if (inkBelow >= 24) break;
            }
          }
          if (inkBelow >= 24) break;
        }
        if (inkBelow >= 24) {
          footnoteDividerYPx = (y0 + y1) >> 1;
        }
      }

      const clearThresh = isOuterEdgeBand ? 204 : 185;
      for (let y = Math.max(0, y0 - 1); y <= Math.min(height - 1, y1 + 1); y++) {
        const off = y * width;
        let runStart = -1;
        for (let x = 0; x <= width; x++) {
          const isInk = x < width && gray[off + x] < clearThresh;
          if (isInk && runStart === -1) {
            runStart = x;
          } else if (!isInk && runStart !== -1) {
            if (x - runStart >= minHorizRun * 0.72) {
              gray.fill(255, off + runStart, off + x);
            }
            runStart = -1;
          }
        }
      }
    }
    i = j + 1;
  }

  // 1b. Slightly-skewed thin lower-page footnote separator rules (e.g. 0.5-1.5 deg tilt across scans):
  // scan a 4px vertical window in [0.60*H .. 0.94*H] for a wide thin run where >=80% columns are <=3px thick.
  if (footnoteDividerYPx === undefined) {
    const winStart = Math.max(4, Math.round(height * 0.6));
    const winEnd = Math.min(height - 8, Math.round(height * 0.94));
    const minSkewedRun = Math.max(85, Math.round(width * 0.28));
    for (let y = winStart; y <= winEnd; y += 2) {
      let runStart = -1;
      for (let x = 0; x <= width; x++) {
        let hit = false;
        if (x < width) {
          for (let dy = 0; dy < 4 && y + dy < height; dy++) {
            if (gray[(y + dy) * width + x] < 185) {
              hit = true;
              break;
            }
          }
        }
        if (hit && runStart === -1) {
          runStart = x;
        } else if (!hit && runStart !== -1) {
          const runLen = x - runStart;
          if (runLen >= minSkewedRun) {
            let thinCols = 0;
            for (let rx = runStart; rx < x; rx++) {
              let colInk = 0;
              for (let dy = -1; dy <= 5; dy++) {
                const sy = y + dy;
                if (sy >= 0 && sy < height && gray[sy * width + rx] < 185) colInk++;
              }
              if (colInk <= 3) thinCols++;
            }
            if (thinCols >= runLen * 0.78) {
              // Confirm real footnote text ink below the rule
              let inkBelow = 0;
              const scanEnd = Math.min(height - 2, Math.round(height * 0.96));
              for (let sy = y + 5; sy <= scanEnd; sy += 2) {
                const sOff = sy * width;
                for (let sx = Math.round(width * 0.08); sx < Math.round(width * 0.92); sx += 3) {
                  if (gray[sOff + sx] < 175) {
                    inkBelow++;
                    if (inkBelow >= 20) break;
                  }
                }
                if (inkBelow >= 20) break;
              }
              if (inkBelow >= 20) {
                footnoteDividerYPx = y + 2;
                // Clean only the thin rule pixels along this detected skewed span
                for (let rx = runStart; rx < x; rx++) {
                  let colInk = 0;
                  for (let dy = -1; dy <= 5; dy++) {
                    const sy = y + dy;
                    if (sy >= 0 && sy < height && gray[sy * width + rx] < 185) colInk++;
                  }
                  if (colInk <= 3) {
                    for (let dy = 0; dy < 4 && y + dy < height; dy++) {
                      gray[(y + dy) * width + rx] = 255;
                    }
                  }
                }
                break;
              }
            }
          }
          runStart = -1;
        }
      }
      if (footnoteDividerYPx !== undefined) break;
    }
  }

  // 2. Thin straight vertical box & outer viewer frame borders (scans full 0..width-1 safely excluding tall Alif/Lam ascenders)
  const minVertRun = Math.max(90, Math.round(height * 0.14));
  const halfW = Math.max(5, Math.min(12, Math.round(width * 0.005)));
  for (let x = 0; x < width; x++) {
    const isOuterCol = x <= 14 || x >= width - 15;
    const colDarkThresh = isOuterCol ? 202 : 172;
    const reqRun = isOuterCol ? Math.max(60, Math.round(height * 0.22)) : minVertRun;
    let run = 0;
    let runStart = -1;
    for (let y = 0; y <= height; y++) {
      const isInk = y < height && gray[y * width + x] < colDarkThresh;
      if (isInk) {
        if (runStart === -1) runStart = y;
        run++;
      } else if (runStart !== -1) {
        if (run >= reqRun) {
          // Confirm it is an isolated thin line (white gap on at least one horizontal side beyond halfW)
          let leftEmpty = 0;
          let rightEmpty = 0;
          const step = Math.max(1, Math.floor(run / 20));
          let checked = 0;
          for (let sy = runStart; sy < y; sy += step) {
            checked++;
            if (x - halfW < 0 || gray[sy * width + x - halfW] >= 204) leftEmpty++;
            if (x + halfW >= width || gray[sy * width + x + halfW] >= 204) rightEmpty++;
          }
          if (checked >= 10 && (leftEmpty >= checked * 0.8 || rightEmpty >= checked * 0.8)) {
            const clearT = isOuterCol ? 208 : 195;
            for (let sy = runStart; sy < y; sy++) {
              const rowOff = sy * width;
              let lx = x;
              while (lx > Math.max(0, x - halfW) && gray[rowOff + lx - 1] < clearT) lx--;
              let rx = x;
              while (rx < Math.min(width - 1, x + halfW) && gray[rowOff + rx + 1] < clearT) rx++;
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

  return { footnoteDividerYPx };
}

function applyUnsharpAndSoftContrast(
  src: Uint8Array,
  width: number,
  height: number,
  amount = 0.48
): Uint8Array {
  const out = new Uint8Array(width * height);
  // Estimate 4th percentile ink floor and 88th percentile paper ceiling using a fast histogram
  const hist = new Uint32Array(256);
  const step = Math.max(1, Math.floor((width * height) / 40000));
  let totalSamples = 0;
  for (let i = 0; i < src.length; i += step) {
    hist[src[i]]++;
    totalSamples++;
  }
  let p04 = 28;
  let p88 = 232;
  let cum = 0;
  const lowTarget = totalSamples * 0.04;
  const highTarget = totalSamples * 0.88;
  let gotLow = false;
  for (let v = 0; v < 256; v++) {
    cum += hist[v];
    if (!gotLow && cum >= lowTarget) {
      p04 = v;
      gotLow = true;
    }
    if (cum >= highTarget) {
      p88 = v;
      break;
    }
  }
  const blackFloor = Math.max(14, Math.min(76, p04));
  const whiteCeil = Math.max(blackFloor + 90, Math.min(244, p88 - 2));
  const span = Math.max(40, whiteCeil - blackFloor);

  // Keep unsharp radius <= 2 so upscaled low-DPI Nastaliq/Naskh strokes never split via white halos
  const radius = width >= 1500 ? 2 : 1;
  const stride = width + 1;
  const intg = new Int32Array(stride * (height + 1));
  for (let y = 1; y <= height; y++) {
    let rowSum = 0;
    const srcOff = (y - 1) * width;
    const dstOff = y * stride;
    const prevOff = (y - 1) * stride;
    for (let x = 1; x <= width; x++) {
      rowSum += src[srcOff + x - 1];
      intg[dstOff + x] = intg[prevOff + x] + rowSum;
    }
  }

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(height - 1, y + radius);
    const r0 = y0 * stride;
    const r1 = (y1 + 1) * stride;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(width - 1, x + radius);
      const area = (y1 - y0 + 1) * (x1 - x0 + 1);
      const blur =
        (intg[r1 + x1 + 1] - intg[r0 + x1 + 1] - intg[r1 + x0] + intg[r0 + x0]) / area;
      const c = src[rowOff + x];
      const sharpened = Math.max(0, Math.min(255, c + amount * (c - blur)));
      if (sharpened >= whiteCeil) {
        out[rowOff + x] = 255;
      } else {
        const linear = Math.max(0, Math.min(1, (sharpened - blackFloor) / span));
        const curved = Math.round(Math.pow(linear, 1.08) * 255);
        out[rowOff + x] = curved >= 244 ? 255 : curved;
      }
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

  // 1. Grayscale conversion (+ dark background inversion if detected, + light chromatic highlight wash removal)
  for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
    const r = inputRgba[i];
    const g = inputRgba[i + 1];
    const b = inputRgba[i + 2];
    let lum: number;
    if (preAnalysis.isDarkBackgroundInverted) {
      lum = 255 - Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    } else {
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const chroma = maxC - minC;
      // Lift light pastel text highlight washes (mint/yellow/cyan/pink) cleanly to paper white
      // while scaling anti-aliased stroke edges smoothly instead of hard-clipping thin strokes
      if (minC >= 182 && chroma >= 14) {
        lum = 255;
      } else if (minC >= 105 && maxC >= 140 && chroma >= 14) {
        lum = Math.min(255, Math.round((minC / 182) * 235));
      } else {
        lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      }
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
  } else if (!preAnalysis.isDarkBackgroundInverted) {
    // Even with watermark removal off, strip strictly clipped chromatic slivers (<=1.8% height right at outer edge)
    // so truncated half-pixel colored URL banner fragments never turn into bogus digits like "31108010"
    const edgeLimit = Math.min(safeH, Math.round(safeH * 0.018));
    for (let y = 0; y < edgeLimit; y++) {
      let chrom = 0;
      let dark = 0;
      for (let x = 0; x < safeW; x++) {
        const o = (y * safeW + x) * 4;
        const r = inputRgba[o];
        const g = inputRgba[o + 1];
        const b = inputRgba[o + 2];
        const max = r > g ? (r > b ? r : b) : g > b ? g : b;
        const min = r < g ? (r < b ? r : b) : g < b ? g : b;
        if (max - min >= 20 && max < 245) chrom++;
        if (lums[y * safeW + x] < 225) dark++;
      }
      if (dark > 0 && chrom >= Math.max(3, dark * 0.3)) {
        lums.fill(255, y * safeW, (y + 1) * safeW);
      }
    }
  }

  // Strip thin outer viewer/page frame rules BEFORE background normalization & sharpening so borders never pollute histograms
  if (suppressRules) {
    suppressThinStraightRules(lums, safeW, safeH);
  }

  // 2. Shadow / uneven illumination removal via coarse background field + division
  // Estimate global paper brightness (80th percentile) so shaded graphics/borders don't divide by dark ink
  const lumsHist = new Uint32Array(256);
  const histStep = Math.max(1, Math.floor(pixelCount / 40000));
  let histTotal = 0;
  for (let p = 0; p < pixelCount; p += histStep) {
    lumsHist[lums[p]]++;
    histTotal++;
  }
  let p80 = 242;
  let cumPaper = 0;
  const targetP80 = histTotal * 0.8;
  for (let v = 0; v < 256; v++) {
    cumPaper += lumsHist[v];
    if (cumPaper >= targetP80) {
      p80 = Math.max(170, v);
      break;
    }
  }
  const paperFloor = Math.max(140, Math.round(p80 * 0.72));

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
          if (v >= paperFloor) {
            maxSampleSum += v;
            sampleCount++;
          }
        }
      }
      bgGrid[r * cols + c] = sampleCount >= 6 ? maxSampleSum / sampleCount : p80;
    }
  }

  const normalized = new Uint8Array(pixelCount);
  for (let y = 0; y < safeH; y++) {
    const fy = Math.max(0, Math.min(rows - 1, ((y + 0.5) * rows) / safeH - 0.5));
    const gy0 = Math.floor(fy);
    const gy1 = Math.min(rows - 1, gy0 + 1);
    const ty = fy - gy0;
    const rowOff = y * safeW;
    for (let x = 0; x < safeW; x++) {
      const fx = Math.max(0, Math.min(cols - 1, ((x + 0.5) * cols) / safeW - 0.5));
      const gx0 = Math.floor(fx);
      const gx1 = Math.min(cols - 1, gx0 + 1);
      const tx = fx - gx0;

      const bg00 = bgGrid[gy0 * cols + gx0];
      const bg10 = bgGrid[gy0 * cols + gx1];
      const bg01 = bgGrid[gy1 * cols + gx0];
      const bg11 = bgGrid[gy1 * cols + gx1];
      const topBg = bg00 * (1 - tx) + bg10 * tx;
      const botBg = bg01 * (1 - tx) + bg11 * tx;
      const bg = Math.max(135, topBg * (1 - ty) + botBg * ty);
      const ratio = (lums[rowOff + x] / bg) * 255;
      normalized[rowOff + x] = Math.min(255, Math.max(0, Math.round(ratio)));
    }
  }

  // 3. Contrast & thresholding:
  // soft_contrast preserves anti-aliased Nastaliq nuqta dots & curves;
  // adaptive_binary uses Sauvola local mean+variance thresholding with a noise-floor guard.
  let processed: Uint8Array = new Uint8Array(pixelCount);
  if (binarize && safeW >= 32 && safeH >= 32) {
    const stride = safeW + 1;
    const integral = new Float64Array(stride * (safeH + 1));
    const integralSq = new Float64Array(stride * (safeH + 1));
    for (let y = 1; y <= safeH; y++) {
      let rowSum = 0;
      let rowSumSq = 0;
      const srcRow = (y - 1) * safeW;
      const dstRow = y * stride;
      const prevRow = (y - 1) * stride;
      for (let x = 1; x <= safeW; x++) {
        const val = normalized[srcRow + x - 1];
        rowSum += val;
        rowSumSq += val * val;
        integral[dstRow + x] = integral[prevRow + x] + rowSum;
        integralSq[dstRow + x] = integralSq[prevRow + x] + rowSumSq;
      }
    }

    const halfWin = Math.max(
      14,
      Math.round(Math.min(safeW, safeH) * (metricProfile === "nastaliq" ? 0.022 : 0.019))
    );
    const sauvolaK = metricProfile === "nastaliq" ? 0.18 : 0.22;
    const sauvolaR = 128;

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
        const sumSq =
          integralSq[r1 + x1 + 1] -
          integralSq[r0 + x1 + 1] -
          integralSq[r1 + x0] +
          integralSq[r0 + x0];
        const localMean = sum / count;
        const localVar = Math.max(0, sumSq / count - localMean * localMean);
        const stdDev = Math.sqrt(localVar);
        const sauvolaThresh = localMean * (1 + sauvolaK * (stdDev / sauvolaR - 1));
        const px = normalized[rowOff + x];
        const contrastDropReq = Math.max(10, localMean * 0.065);
        if (px < Math.min(212, sauvolaThresh) && px < localMean - contrastDropReq) {
          processed[rowOff + x] = Math.min(64, Math.round(px * 0.34));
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
      metricProfile === "nastaliq" ? 0.30 : 0.26
    );
  }

  // Remove strictly isolated 1x1 scanner dust speckles whose 8 neighbors are all clean paper (>= 218),
  // preserving every multi-pixel Nastaliq nuqta, hamza, and diacritic dot.
  if (safeW >= 16 && safeH >= 16) {
    for (let y = 1; y < safeH - 1; y++) {
      const rowOff = y * safeW;
      const prevOff = (y - 1) * safeW;
      const nextOff = (y + 1) * safeW;
      for (let x = 1; x < safeW - 1; x++) {
        if (processed[rowOff + x] >= 185) continue;
        if (
          processed[prevOff + x - 1] >= 218 &&
          processed[prevOff + x] >= 218 &&
          processed[prevOff + x + 1] >= 218 &&
          processed[rowOff + x - 1] >= 218 &&
          processed[rowOff + x + 1] >= 218 &&
          processed[nextOff + x - 1] >= 218 &&
          processed[nextOff + x] >= 218 &&
          processed[nextOff + x + 1] >= 218
        ) {
          processed[rowOff + x] = 255;
        }
      }
    }
  }

  // On upscaled (>=1500px wide) binary scans, remove tiny isolated <=2x2 halftone/JPEG dust specks
  // completely surrounded by clean white border (real Nastaliq nuqtas at this DPI are >= 4x4 px)
  if (binarize && safeW >= 1500 && safeH >= 1500) {
    for (let y = 1; y < safeH - 2; y++) {
      const rM1 = (y - 1) * safeW;
      const r0 = y * safeW;
      const r1 = (y + 1) * safeW;
      const r2 = (y + 2) * safeW;
      for (let x = 1; x < safeW - 2; x++) {
        if (processed[r0 + x] >= 180) continue;
        const borderWhite =
          processed[rM1 + x - 1] >= 220 &&
          processed[rM1 + x] >= 220 &&
          processed[rM1 + x + 1] >= 220 &&
          processed[rM1 + x + 2] >= 220 &&
          processed[r0 + x - 1] >= 220 &&
          processed[r0 + x + 2] >= 220 &&
          processed[r1 + x - 1] >= 220 &&
          processed[r1 + x + 2] >= 220 &&
          processed[r2 + x - 1] >= 220 &&
          processed[r2 + x] >= 220 &&
          processed[r2 + x + 1] >= 220 &&
          processed[r2 + x + 2] >= 220;
        if (borderWhite) {
          processed[r0 + x] = 255;
          processed[r0 + x + 1] = 255;
          processed[r1 + x] = 255;
          processed[r1 + x + 1] = 255;
        }
      }
    }
  }

  let detectedFootnoteDividerYPx: number | undefined;
  if (suppressRules) {
    const ruleInfo = suppressThinStraightRules(processed, safeW, safeH);
    detectedFootnoteDividerYPx = ruleInfo.footnoteDividerYPx;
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
          const fx = cxFull + dx * cos - dy * sin;
          const fy = cyFull + dx * sin + dy * cos;
          const x0 = Math.floor(fx);
          const y0 = Math.floor(fy);
          if (x0 >= 0 && x0 < safeW - 1 && y0 >= 0 && y0 < safeH - 1) {
            const tx = fx - x0;
            const ty = fy - y0;
            const p00 = processed[y0 * safeW + x0];
            const p10 = processed[y0 * safeW + x0 + 1];
            const p01 = processed[(y0 + 1) * safeW + x0];
            const p11 = processed[(y0 + 1) * safeW + x0 + 1];
            const val =
              (p00 * (1 - tx) + p10 * tx) * (1 - ty) +
              (p01 * (1 - tx) + p11 * tx) * ty;
            rotated[dOff + x] = Math.min(255, Math.max(0, Math.round(val)));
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
  const shiftedFootnoteDividerYPx =
    detectedFootnoteDividerYPx !== undefined
      ? detectedFootnoteDividerYPx - cropY0 + quietPad
      : undefined;
  const validFootnoteDividerYPx =
    shiftedFootnoteDividerYPx !== undefined &&
    shiftedFootnoteDividerYPx >= Math.round(outH * 0.45) &&
    shiftedFootnoteDividerYPx < outH - 8
      ? shiftedFootnoteDividerYPx
      : undefined;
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
    footnoteDividerYPx: validFootnoteDividerYPx,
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
