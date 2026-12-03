import type { DetectedImageScript } from "./ocrQualityGate";

export interface MaskedBandInfo {
  role: "top_watermark" | "bottom_watermark" | "header_footer";
  topPct: number;
  heightPct: number;
  reason: string;
}

export interface LineBandBox {
  y0: number;
  y1: number;
  x0: number;
  x1: number;
  inkPixels: number;
}

export interface ImageScriptAnalysis {
  detectedImageScript: DetectedImageScript;
  arabicScriptScore: number; // 0..100
  latinScriptScore: number; // 0..100
  dotComponentShare: number;
  wideLigatureShare: number;
  narrowStemShare: number;
  isDarkBackgroundInverted: boolean;
  maskedBands: MaskedBandInfo[];
  lineBands: LineBandBox[];
  width: number;
  height: number;
}

interface RawBand {
  y0: number;
  y1: number;
  x0: number;
  x1: number;
  inkPixels: number;
  coloredBgPixels: number;
}

interface ComponentStat {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  area: number;
}

function extractComponentsInRegion(
  bin: Uint8Array,
  width: number,
  height: number,
  yStart: number,
  yEnd: number,
  xStart = 0,
  xEnd = width - 1
): ComponentStat[] {
  const yMin = Math.max(0, yStart);
  const yMax = Math.min(height - 1, yEnd);
  const xMin = Math.max(0, xStart);
  const xMax = Math.min(width - 1, xEnd);
  const regionH = yMax - yMin + 1;
  const regionW = xMax - xMin + 1;
  if (regionH <= 0 || regionW <= 0) return [];

  const visited = new Uint8Array(regionH * regionW);
  const queue = new Int32Array(regionH * regionW);
  const components: ComponentStat[] = [];

  for (let y = yMin; y <= yMax; y++) {
    const imgOff = y * width;
    const visOff = (y - yMin) * regionW;
    for (let x = xMin; x <= xMax; x++) {
      if (bin[imgOff + x] === 0) continue;
      const vIdx = visOff + (x - xMin);
      if (visited[vIdx]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = y * width + x;
      visited[vIdx] = 1;

      let cx0 = x;
      let cx1 = x;
      let cy0 = y;
      let cy1 = y;
      let area = 0;

      while (head < tail) {
        const cur = queue[head++];
        const py = Math.floor(cur / width);
        const px = cur - py * width;
        area++;
        if (px < cx0) cx0 = px;
        if (px > cx1) cx1 = px;
        if (py < cy0) cy0 = py;
        if (py > cy1) cy1 = py;

        // 8-connected neighbors keep cursive Arabic ligature diagonals together cleanly
        for (let dy = -1; dy <= 1; dy++) {
          const ny = py + dy;
          if (ny < yMin || ny > yMax) continue;
          const nImgOff = ny * width;
          const nVisOff = (ny - yMin) * regionW;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = px + dx;
            if (nx < xMin || nx > xMax) continue;
            if (bin[nImgOff + nx] === 0) continue;
            const nVIdx = nVisOff + (nx - xMin);
            if (!visited[nVIdx]) {
              visited[nVIdx] = 1;
              queue[tail++] = nImgOff + nx;
            }
          }
        }
      }

      if (area >= 2) {
        components.push({ x0: cx0, y0: cy0, x1: cx1, y1: cy1, area });
      }
    }
  }

  return components;
}

function classifyRegionScriptMetrics(
  bin: Uint8Array,
  width: number,
  height: number,
  bands: RawBand[],
  medianBandHeight: number
): {
  arabicScore: number;
  latinScore: number;
  dotShare: number;
  wideLigatureShare: number;
  narrowStemShare: number;
  componentCount: number;
} {
  if (bands.length === 0) {
    return {
      arabicScore: 0,
      latinScore: 0,
      dotShare: 0,
      wideLigatureShare: 0,
      narrowStemShare: 0,
      componentCount: 0,
    };
  }

  const refH = Math.max(12, medianBandHeight);
  let totalComps = 0;
  let dotComps = 0;
  let wideLigatures = 0;
  let narrowStems = 0;
  let nonDotComps = 0;

  // Sample up to 14 evenly spaced bands for bounded fast latency (<15ms even on 3000px pages)
  const step = bands.length > 14 ? Math.ceil(bands.length / 14) : 1;
  for (let i = 0; i < bands.length; i += step) {
    const b = bands[i];
    const bandH = Math.max(10, b.y1 - b.y0 + 1);
    const localRef = Math.min(refH * 1.4, Math.max(refH * 0.7, bandH));
    const comps = extractComponentsInRegion(bin, width, height, b.y0, b.y1, b.x0, b.x1);

    for (const c of comps) {
      const cw = c.x1 - c.x0 + 1;
      const ch = c.y1 - c.y0 + 1;
      // Skip tiny 1-2px scanner dust or full-width horizontal divider rules
      if (c.area <= 2 || (cw > width * 0.45 && ch <= Math.max(4, localRef * 0.14))) {
        continue;
      }
      totalComps++;

      // Detached dot / nuqta / harakat mark (small component noticeably smaller than x-height)
      const isDotLike =
        cw <= localRef * 0.34 &&
        ch <= localRef * 0.34 &&
        c.area <= localRef * localRef * 0.14;

      if (isDotLike) {
        dotComps++;
      } else {
        nonDotComps++;
        const aspect = cw / Math.max(1, ch);
        if (cw >= localRef * 0.85 || (aspect >= 1.55 && cw >= localRef * 0.65)) {
          wideLigatures++;
        } else if (
          ch >= localRef * 0.38 &&
          ch <= localRef * 1.15 &&
          aspect >= 0.3 &&
          aspect <= 1.25 &&
          cw <= localRef * 0.78
        ) {
          narrowStems++;
        }
      }
    }
  }

  if (totalComps < 6) {
    return {
      arabicScore: 0,
      latinScore: 0,
      dotShare: 0,
      wideLigatureShare: 0,
      narrowStemShare: 0,
      componentCount: totalComps,
    };
  }

  const dotShare = dotComps / totalComps;
  const safeNonDot = Math.max(1, nonDotComps);
  const wideLigatureShare = wideLigatures / safeNonDot;
  const narrowStemShare = narrowStems / safeNonDot;

  // Empirically calibrated geometric scoring:
  // Arabic/Urdu print has 25-65% dot/diacritic blobs + wide cursive ligature groups;
  // Latin print has <=10% dots (i/j), minimal wide ligatures, high uniform narrow-stem ratio.
  const arabicScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Math.min(55, dotShare * 145) +
          Math.min(45, wideLigatureShare * 110) -
          Math.max(0, narrowStemShare - 0.78) * 60
      )
    )
  );
  const latinScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        Math.min(55, narrowStemShare * 68) +
          (dotShare < 0.14 ? (0.14 - dotShare) * 210 : 0) +
          (wideLigatureShare < 0.12 ? (0.12 - wideLigatureShare) * 140 : 0)
      )
    )
  );

  return {
    arabicScore,
    latinScore,
    dotShare: Number(dotShare.toFixed(3)),
    wideLigatureShare: Number(wideLigatureShare.toFixed(3)),
    narrowStemShare: Number(narrowStemShare.toFixed(3)),
    componentCount: totalComps,
  };
}

/**
 * Pure pixel-buffer analyzer: works identically in WebView Canvas and headless Node benchmarks.
 * 1. Detects dark-background / light-ink inversion
 * 2. Segments horizontal line bands
 * 3. Identifies edge URL/watermark banners (e.g. colored "www.KitaboSunnat.com" header bar)
 * 4. Classifies primary body script ("arabic_script" vs "latin" vs "mixed") purely from ink geometry
 */
export function analyzeImagePixelsForOcr(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): ImageScriptAnalysis {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const totalPixels = safeW * safeH;
  if (totalPixels < 64 || rgba.length < totalPixels * 4) {
    return {
      detectedImageScript: "unknown",
      arabicScriptScore: 0,
      latinScriptScore: 0,
      dotComponentShare: 0,
      wideLigatureShare: 0,
      narrowStemShare: 0,
      isDarkBackgroundInverted: false,
      maskedBands: [],
      lineBands: [],
      width: safeW,
      height: safeH,
    };
  }

  // Downsample internally to <= ~960px longest side for super fast O(1M) pixel script + band geometry
  const analysisScale = Math.min(1, 960 / Math.max(safeW, safeH));
  const aw = Math.max(32, Math.round(safeW * analysisScale));
  const ah = Math.max(32, Math.round(safeH * analysisScale));
  const aPixels = aw * ah;

  const lums = new Uint8Array(aPixels);
  const isColoredBg = new Uint8Array(aPixels);
  const hist = new Uint32Array(256);

  for (let ay = 0; ay < ah; ay++) {
    const sy = Math.min(safeH - 1, Math.floor(ay / analysisScale));
    const sRowOff = sy * safeW;
    const aRowOff = ay * aw;
    for (let ax = 0; ax < aw; ax++) {
      const sx = Math.min(safeW - 1, Math.floor(ax / analysisScale));
      const idx = (sRowOff + sx) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const lum = Math.min(255, Math.max(0, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
      lums[aRowOff + ax] = lum;
      hist[lum]++;
      const chroma = Math.max(r, g, b) - Math.min(r, g, b);
      // Colored banner/watermark tint (e.g. KitaboSunnat green strip) while still non-black
      if (chroma >= 28 && lum >= 75) {
        isColoredBg[aRowOff + ax] = 1;
      }
    }
  }

  // Median luminance check for dark-background pages
  let cum = 0;
  let medianLum = 255;
  const half = aPixels >> 1;
  for (let b = 0; b < 256; b++) {
    cum += hist[b];
    if (cum >= half) {
      medianLum = b;
      break;
    }
  }
  const shouldInvert = medianLum < 120;

  // Local Otsu-like ink binarization relative to median paper brightness
  const paperLum = shouldInvert ? 255 - medianLum : medianLum;
  const inkCutoff = Math.max(95, Math.min(198, Math.round(paperLum * 0.72)));

  const bin = new Uint8Array(aPixels);
  const rowInk = new Uint32Array(ah);
  const rowColorBg = new Uint32Array(ah);

  for (let ay = 0; ay < ah; ay++) {
    const off = ay * aw;
    let rInk = 0;
    let rCol = 0;
    for (let ax = 0; ax < aw; ax++) {
      const lum = shouldInvert ? 255 - lums[off + ax] : lums[off + ax];
      if (lum < inkCutoff) {
        bin[off + ax] = 1;
        rInk++;
      }
      if (isColoredBg[off + ax]) rCol++;
    }
    rowInk[ay] = rInk;
    rowColorBg[ay] = rCol;
  }

  // Group horizontal bands using row ink projection
  const minRowInk = Math.max(2, Math.floor(aw * 0.006));
  const mergeGap = Math.max(2, Math.round(ah * 0.004));
  const rawBands: RawBand[] = [];

  let inBand = false;
  let bStart = 0;
  let gapRun = 0;
  for (let ay = 0; ay < ah; ay++) {
    if (rowInk[ay] >= minRowInk) {
      if (!inBand) {
        inBand = true;
        bStart = ay;
      }
      gapRun = 0;
    } else if (inBand) {
      gapRun++;
      if (gapRun > mergeGap) {
        const bEnd = ay - gapRun;
        rawBands.push({ y0: bStart, y1: bEnd, x0: aw, x1: 0, inkPixels: 0, coloredBgPixels: 0 });
        inBand = false;
      }
    }
  }
  if (inBand) {
    rawBands.push({ y0: bStart, y1: ah - 1, x0: aw, x1: 0, inkPixels: 0, coloredBgPixels: 0 });
  }

  // Compute tight horizontal bounds & filter dust rows
  const validBands: RawBand[] = [];
  for (const b of rawBands) {
    const bh = b.y1 - b.y0 + 1;
    if (bh < 4) continue;
    let x0 = aw;
    let x1 = 0;
    let inkSum = 0;
    let colSum = 0;
    for (let ay = b.y0; ay <= b.y1; ay++) {
      const off = ay * aw;
      colSum += rowColorBg[ay];
      for (let ax = 0; ax < aw; ax++) {
        if (bin[off + ax]) {
          inkSum++;
          if (ax < x0) x0 = ax;
          if (ax > x1) x1 = ax;
        }
      }
    }
    if (inkSum < Math.max(12, bh * 2)) continue;
    validBands.push({ y0: b.y0, y1: b.y1, x0, x1, inkPixels: inkSum, coloredBgPixels: colSum });
  }

  const bandHeights = validBands.map((b) => b.y1 - b.y0 + 1).sort((a, b) => a - b);
  const medianBandH =
    bandHeights.length > 0 ? bandHeights[Math.floor(bandHeights.length / 2)] : Math.round(ah * 0.04);

  // Detect thin top/bottom <= 6% edge strips confirmed to contain Latin-only text (never inside main body)
  const maskedIndices = new Set<number>();
  const maskedBands: MaskedBandInfo[] = [];

  const checkEdgeWatermarkBand = (idx: number, role: "top_watermark" | "bottom_watermark") => {
    const b = validBands[idx];
    if (!b) return;
    const bandH = b.y1 - b.y0 + 1;
    if (bandH > ah * 0.06) return;

    // Evaluate geometry of this edge band to confirm Latin-only (never Arabic/Urdu ink)
    const bandStats = classifyRegionScriptMetrics(bin, aw, ah, [b], bandH);
    const isLatinOnlyEdge =
      bandStats.componentCount >= 4 &&
      bandStats.latinScore >= 24 &&
      bandStats.latinScore >= bandStats.arabicScore + 18 &&
      bandStats.dotShare <= 0.14 &&
      bandStats.wideLigatureShare <= 0.16;

    if (isLatinOnlyEdge) {
      const clampedTopPct = Math.max(0, Number(((b.y0 / ah) * 100).toFixed(1)));
      const clampedHeightPct = Math.min(6, Number((((bandH + 2) / ah) * 100).toFixed(1)));
      maskedIndices.add(idx);
      maskedBands.push({
        role,
        topPct: clampedTopPct,
        heightPct: clampedHeightPct,
        reason: "edge_latin_only_strip",
      });
    }
  };

  if (validBands.length >= 2) {
    // Only consider the outermost top band strictly within the top 6% of the page
    if (validBands[0].y1 <= ah * 0.06) {
      checkEdgeWatermarkBand(0, "top_watermark");
    }
    // Only consider the outermost bottom band strictly within the bottom 6% of the page
    const lastIdx = validBands.length - 1;
    if (validBands[lastIdx].y0 >= ah * 0.94) {
      checkEdgeWatermarkBand(lastIdx, "bottom_watermark");
    }
  }

  // Body bands excluding any edge strip drive primary script detection
  const bodyBands = validBands.filter((_, idx) => !maskedIndices.has(idx));
  const scriptBands = bodyBands.length > 0 ? bodyBands : validBands;
  const metrics = classifyRegionScriptMetrics(bin, aw, ah, scriptBands, medianBandH);

  // Sub-split merged multi-line bands (common in tightly spaced Nastaliq pages) at row-ink valleys
  const splitBodyBands: RawBand[] = [];
  const valleyHeightTrigger = Math.max(15, Math.round(medianBandH * 1.48));
  for (const b of bodyBands) {
    const bh = b.y1 - b.y0 + 1;
    if (bh <= valleyHeightTrigger) {
      splitBodyBands.push(b);
      continue;
    }
    const localMinInk = Math.max(3, Math.floor((b.x1 - b.x0 + 1) * 0.028));
    let subStart = b.y0;
    const minSubH = Math.max(7, Math.round(medianBandH * 0.52));
    for (let y = b.y0 + minSubH; y <= b.y1 - minSubH; y++) {
      const smoothed = (rowInk[y - 1] + rowInk[y] * 2 + rowInk[y + 1]) * 0.25;
      if (
        rowInk[y] <= localMinInk &&
        smoothed <= localMinInk * 1.25 &&
        rowInk[y] <= rowInk[y - 1] &&
        rowInk[y] <= rowInk[y + 1]
      ) {
        if (y - subStart >= minSubH) {
          splitBodyBands.push({
            y0: subStart,
            y1: y,
            x0: b.x0,
            x1: b.x1,
            inkPixels: b.inkPixels,
            coloredBgPixels: b.coloredBgPixels,
          });
          subStart = y + 1;
          y += Math.max(2, Math.round(minSubH * 0.5));
        }
      }
    }
    if (b.y1 - subStart + 1 >= 4) {
      splitBodyBands.push({
        y0: subStart,
        y1: b.y1,
        x0: b.x0,
        x1: b.x1,
        inkPixels: b.inkPixels,
        coloredBgPixels: b.coloredBgPixels,
      });
    }
  }

  let detectedImageScript: DetectedImageScript = "unknown";
  if (metrics.componentCount >= 6) {
    if (metrics.arabicScore >= metrics.latinScore + 12) {
      detectedImageScript = "arabic_script";
    } else if (metrics.latinScore >= metrics.arabicScore + 16 && metrics.dotShare < 0.16) {
      detectedImageScript = "latin";
    } else if (metrics.arabicScore >= 28 && metrics.latinScore >= 28) {
      detectedImageScript = "mixed";
    } else if (metrics.dotShare >= 0.18 || metrics.wideLigatureShare >= 0.14) {
      detectedImageScript = "arabic_script";
    } else {
      detectedImageScript = "latin";
    }
  }

  // Project bands back up to full input pixel coordinates
  const invScale = 1 / analysisScale;
  const lineBands: LineBandBox[] = splitBodyBands.map((b) => ({
    y0: Math.max(0, Math.floor(b.y0 * invScale)),
    y1: Math.min(safeH - 1, Math.ceil((b.y1 + 1) * invScale) - 1),
    x0: Math.max(0, Math.floor(b.x0 * invScale)),
    x1: Math.min(safeW - 1, Math.ceil((b.x1 + 1) * invScale) - 1),
    inkPixels: Math.round(b.inkPixels * invScale * invScale),
  }));

  return {
    detectedImageScript,
    arabicScriptScore: metrics.arabicScore,
    latinScriptScore: metrics.latinScore,
    dotComponentShare: metrics.dotShare,
    wideLigatureShare: metrics.wideLigatureShare,
    narrowStemShare: metrics.narrowStemShare,
    isDarkBackgroundInverted: shouldInvert,
    maskedBands,
    lineBands,
    width: safeW,
    height: safeH,
  };
}
