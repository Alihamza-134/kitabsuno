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
  likelyFontStyle?: "nastaliq" | "naskh" | "unknown";
  dotDensity?: number;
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
  hasTwoColumns?: boolean;
  columnSplitX?: number;
  footnoteDividerYPx?: number;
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
    const comps = extractComponentsInRegion(bin, width, height, b.y0, b.y1, b.x0, b.x1);
    const filtered: ComponentStat[] = [];
    const bandHeights: number[] = [];

    for (const c of comps) {
      const cw = c.x1 - c.x0 + 1;
      const ch = c.y1 - c.y0 + 1;
      const fillRatio = c.area / Math.max(1, cw * ch);
      // Skip tiny 1-2px scanner dust, full-width divider rules, or giant UI button/card fills
      if (
        c.area <= 2 ||
        (cw > width * 0.45 && ch <= Math.max(4, refH * 0.14)) ||
        (cw >= Math.max(24, refH * 3.0) && ch >= Math.max(16, refH * 0.85) && fillRatio >= 0.48) ||
        (cw > width * 0.5 && ch > bandH * 0.7 && fillRatio < 0.28)
      ) {
        continue;
      }
      filtered.push(c);
      if (
        ch >= Math.max(5, Math.min(8, Math.round(bandH * 0.25))) &&
        ch <= bandH * 0.96 &&
        cw < width * 0.35
      ) {
        bandHeights.push(ch);
      }
    }

    bandHeights.sort((x, y) => x - y);
    const bandBodyH =
      bandHeights.length >= 4
        ? bandHeights[Math.min(bandHeights.length - 1, Math.floor(bandHeights.length * 0.65))]
        : bandH;
    const localRef = Math.max(
      7,
      Math.min(refH * 1.35, Math.max(Math.min(refH * 0.7, bandBodyH * 1.15), bandBodyH))
    );

    for (const c of filtered) {
      const cw = c.x1 - c.x0 + 1;
      const ch = c.y1 - c.y0 + 1;
      totalComps++;

      // Detached dot / nuqta / harakat mark (small component noticeably smaller than local body glyph height)
      const isDotLike =
        cw <= localRef * 0.34 &&
        ch <= localRef * 0.34 &&
        c.area <= localRef * localRef * 0.14;

      if (isDotLike) {
        dotComps++;
      } else {
        nonDotComps++;
        const aspect = cw / Math.max(1, ch);
        if (cw >= localRef * 0.92 || (aspect >= 1.65 && cw >= localRef * 0.68)) {
          wideLigatures++;
        } else if (
          ch >= localRef * 0.36 &&
          ch <= localRef * 1.25 &&
          aspect >= 0.25 &&
          aspect <= 1.25 &&
          cw <= localRef * 0.85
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
  const minRowInk = Math.max(2, Math.floor(aw * 0.0045));
  // Tighter mergeGap preserves 2-3px gutters between tight Nastaliq lines (page24)
  const mergeGap = Math.max(1, Math.round(ah * 0.0022));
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
    if (inkSum < Math.max(8, Math.round(bh * 1.35))) continue;
    // Drop thin outer-margin scanner scratches / border ticks so they never count as missing text bands
    if (x1 - x0 + 1 < Math.max(4, Math.round(aw * 0.025)) && inkSum < Math.round(ah * 0.14)) {
      continue;
    }
    validBands.push({ y0: b.y0, y1: b.y1, x0, x1, inkPixels: inkSum, coloredBgPixels: colSum });
  }

  // Prevent mega-merged paragraph blocks from inflating medianBandH and disabling valley splits
  const bandHeights = validBands.map((b) => b.y1 - b.y0 + 1).sort((a, b) => a - b);
  const plausibleLineHeights = bandHeights.filter(
    (bh) => bh >= Math.max(8, Math.round(ah * 0.012)) && bh <= Math.round(ah * 0.078)
  );
  const typicalLineH =
    plausibleLineHeights.length > 0
      ? plausibleLineHeights[Math.floor(plausibleLineHeights.length / 2)]
      : bandHeights.length > 0
        ? Math.min(Math.round(ah * 0.042), Math.max(Math.round(ah * 0.032), bandHeights[0]))
        : Math.round(ah * 0.036);

  // Detect thin top/bottom <= 6% edge strips confirmed to contain Latin-only text or chromatic URL/banner watermarks
  const maskedIndices = new Set<number>();
  const maskedBands: MaskedBandInfo[] = [];

  const checkEdgeWatermarkBand = (idx: number, role: "top_watermark" | "bottom_watermark") => {
    const b = validBands[idx];
    if (!b) return;
    const bandH = b.y1 - b.y0 + 1;
    if (bandH > ah * 0.06) return;

    // Evaluate geometry of this edge band to confirm Latin-only or strong chromatic banner ink
    const bandStats = classifyRegionScriptMetrics(bin, aw, ah, [b], bandH);
    const chromaRatio = b.coloredBgPixels / Math.max(1, b.inkPixels);
    const isLatinOnlyEdge =
      bandStats.componentCount >= 4 &&
      bandStats.latinScore >= 24 &&
      bandStats.latinScore >= bandStats.arabicScore + 18 &&
      bandStats.dotShare <= 0.14 &&
      bandStats.wideLigatureShare <= 0.16;

    // Handles green anti-aliased URL strips ("www.KitaboSunnat.com") & colored edge banners
    // strictly inside outer edge bands while leaving normal black headers untouched.
    const isChromaticEdgeUrlBanner =
      bandH <= ah * 0.045 &&
      chromaRatio >= 0.22 &&
      ((role === "top_watermark" &&
        b.y1 <= ah * 0.055 &&
        ((bandStats.latinScore >= 14 && bandStats.latinScore + 8 >= bandStats.arabicScore) ||
          (b.y1 <= ah * 0.032 && chromaRatio >= 0.35))) ||
        (role === "bottom_watermark" && b.y0 >= ah * 0.955 && chromaRatio >= 0.35));

    if (isLatinOnlyEdge || isChromaticEdgeUrlBanner) {
      const clampedTopPct = Math.max(0, Number(((b.y0 / ah) * 100).toFixed(1)));
      const clampedHeightPct = Math.min(6, Number((((bandH + 2) / ah) * 100).toFixed(1)));
      maskedIndices.add(idx);
      maskedBands.push({
        role,
        topPct: clampedTopPct,
        heightPct: clampedHeightPct,
        reason: isLatinOnlyEdge ? "edge_latin_only_strip" : "edge_chromatic_watermark_strip",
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

  // Body bands excluding any edge strip
  const bodyBands = validBands.filter((_, idx) => !maskedIndices.has(idx));

  // Sub-split merged multi-line bands (common in tightly spaced Nastaliq pages) at row-ink valleys
  const splitBodyBands: RawBand[] = [];
  const valleyHeightTrigger = Math.max(12, Math.round(typicalLineH * 1.32));
  for (const b of bodyBands) {
    const bh = b.y1 - b.y0 + 1;
    if (bh <= valleyHeightTrigger) {
      splitBodyBands.push(b);
      continue;
    }

    // Compute average row ink inside non-empty rows of this merged block for adaptive valley detection
    let rowSumInk = 0;
    let activeRows = 0;
    for (let y = b.y0; y <= b.y1; y++) {
      if (rowInk[y] > 0) {
        rowSumInk += rowInk[y];
        activeRows++;
      }
    }
    const meanRowInk = activeRows > 0 ? rowSumInk / activeRows : 0;
    const bandW = Math.max(16, b.x1 - b.x0 + 1);
    const localMinInk = Math.max(
      3,
      Math.min(
        Math.floor(bandW * 0.068),
        Math.max(Math.floor(bandW * 0.032), Math.round(meanRowInk * 0.36))
      )
    );

    let subStart = b.y0;
    const minSubH = Math.max(7, Math.round(typicalLineH * 0.52));
    for (let y = b.y0 + minSubH; y <= b.y1 - minSubH; y++) {
      const smoothed = (rowInk[y - 1] + rowInk[y] * 2 + rowInk[y + 1]) * 0.25;
      if (
        rowInk[y] <= localMinInk &&
        smoothed <= localMinInk * 1.28 &&
        rowInk[y] <= rowInk[y - 1] &&
        rowInk[y] <= rowInk[y + 1]
      ) {
        if (y - subStart >= minSubH) {
          // Tighten horizontal bounds and ink count for the split sub-band
          let sx0 = b.x1;
          let sx1 = b.x0;
          let sInk = 0;
          for (let sy = subStart; sy <= y; sy++) {
            const off = sy * aw;
            for (let sx = b.x0; sx <= b.x1; sx++) {
              if (bin[off + sx]) {
                sInk++;
                if (sx < sx0) sx0 = sx;
                if (sx > sx1) sx1 = sx;
              }
            }
          }
          if (sInk >= 8 && sx1 >= sx0) {
            splitBodyBands.push({
              y0: subStart,
              y1: y,
              x0: sx0,
              x1: sx1,
              inkPixels: sInk,
              coloredBgPixels: b.coloredBgPixels,
            });
          }
          subStart = y + 1;
          y += Math.max(2, Math.round(minSubH * 0.45));
        }
      }
    }
    if (b.y1 - subStart + 1 >= 4) {
      let sx0 = b.x1;
      let sx1 = b.x0;
      let sInk = 0;
      for (let sy = subStart; sy <= b.y1; sy++) {
        const off = sy * aw;
        for (let sx = b.x0; sx <= b.x1; sx++) {
          if (bin[off + sx]) {
            sInk++;
            if (sx < sx0) sx0 = sx;
            if (sx > sx1) sx1 = sx;
          }
        }
      }
      if (sInk >= 8 && sx1 >= sx0) {
        splitBodyBands.push({
          y0: subStart,
          y1: b.y1,
          x0: sx0,
          x1: sx1,
          inkPixels: sInk,
          coloredBgPixels: b.coloredBgPixels,
        });
      }
    }
  }

  // If ornate outer left/right page borders or oval frames kept an interior text block merged (>14% page height),
  // probe centered interior X windows ([18..82%], [26..74%], [34..66%]) so actual text lines separate cleanly.
  const extractInteriorSubs = (sb: RawBand, fracL: number, fracR: number): RawBand[] => {
    const ix0 = Math.max(sb.x0, Math.round(aw * fracL));
    const ix1 = Math.min(sb.x1, Math.round(aw * fracR));
    if (ix1 - ix0 < 24) return [];
    const minInteriorInk = Math.max(2, Math.floor((ix1 - ix0 + 1) * 0.01));
    const subs: RawBand[] = [];
    let inSub = false;
    let iStart = sb.y0;
    let iGap = 0;

    const pushSlice = (yStart: number, yEnd: number) => {
      if (yEnd - yStart + 1 < 4) return;
      let sx0 = ix1;
      let sx1 = ix0;
      let sInk = 0;
      for (let sy = yStart; sy <= yEnd; sy++) {
        const sOff = sy * aw;
        for (let sx = ix0; sx <= ix1; sx++) {
          if (bin[sOff + sx]) {
            sInk++;
            if (sx < sx0) sx0 = sx;
            if (sx > sx1) sx1 = sx;
          }
        }
      }
      if (sInk >= 8 && sx1 >= sx0) {
        subs.push({
          y0: yStart,
          y1: yEnd,
          x0: sx0,
          x1: sx1,
          inkPixels: sInk,
          coloredBgPixels: 0,
        });
      }
    };

    for (let y = sb.y0; y <= sb.y1; y++) {
      const off = y * aw;
      let iInk = 0;
      for (let x = ix0; x <= ix1; x++) {
        if (bin[off + x]) iInk++;
      }
      if (iInk >= minInteriorInk) {
        if (!inSub) {
          inSub = true;
          iStart = y;
        }
        iGap = 0;
      } else if (inSub) {
        iGap++;
        if (iGap > mergeGap) {
          pushSlice(iStart, y - iGap);
          inSub = false;
        }
      }
    }
    if (inSub) {
      pushSlice(iStart, sb.y1);
    }
    return subs;
  };

  const refinedBodyBands: RawBand[] = [];
  for (const sb of splitBodyBands) {
    const sbh = sb.y1 - sb.y0 + 1;
    if (sbh <= Math.round(ah * 0.14) || sb.x1 - sb.x0 + 1 < aw * 0.48) {
      refinedBodyBands.push(sb);
      continue;
    }
    let bestSubs: RawBand[] = [];
    for (const [fL, fR] of [
      [0.18, 0.82],
      [0.26, 0.74],
      [0.34, 0.66],
    ] as const) {
      const candidateSubs = extractInteriorSubs(sb, fL, fR);
      // Filter out thick top/bottom horizontal frame borders that span almost the full sub-window without normal line height
      const proseSized = candidateSubs.filter((c) => {
        const ch = c.y1 - c.y0 + 1;
        return ch >= 5 && ch <= Math.round(ah * 0.15);
      });
      if (proseSized.length > bestSubs.length) {
        bestSubs = proseSized;
      }
      if (proseSized.length >= 4) break;
    }
    if (bestSubs.length >= 2) {
      refinedBodyBands.push(...bestSubs);
    } else {
      refinedBodyBands.push(sb);
    }
  }
  splitBodyBands.length = 0;
  // Re-merge tiny adjacent vertical sub-slices (e.g. tall Nastaliq ascenders separated by a 2-4px valley from baseline)
  const sortedRefined = [...refinedBodyBands].sort((a, b) => a.y0 - b.y0);
  for (const rb of sortedRefined) {
    const prev = splitBodyBands[splitBodyBands.length - 1];
    if (prev) {
      const gap = rb.y0 - prev.y1 - 1;
      const prevH = prev.y1 - prev.y0 + 1;
      const currH = rb.y1 - rb.y0 + 1;
      const combinedH = rb.y1 - prev.y0 + 1;
      const xOv = Math.max(0, Math.min(prev.x1, rb.x1) - Math.max(prev.x0, rb.x0) + 1);
      const minW = Math.max(1, Math.min(prev.x1 - prev.x0 + 1, rb.x1 - rb.x0 + 1));
      if (
        gap >= 0 &&
        gap <= Math.max(4, Math.round(typicalLineH * 0.18)) &&
        (prevH < typicalLineH * 0.72 || currH < typicalLineH * 0.72) &&
        combinedH <= Math.round(typicalLineH * 1.45) &&
        xOv / minW >= 0.45
      ) {
        prev.y1 = Math.max(prev.y1, rb.y1);
        prev.x0 = Math.min(prev.x0, rb.x0);
        prev.x1 = Math.max(prev.x1, rb.x1);
        prev.inkPixels += rb.inkPixels;
        prev.coloredBgPixels += rb.coloredBgPixels;
        continue;
      }
    }
    splitBodyBands.push({ ...rb });
  }

  // Recompute refined median line height after sub-splitting, then classify script on body bands
  const splitHeights = splitBodyBands
    .map((b) => b.y1 - b.y0 + 1)
    .filter((bh) => bh >= Math.max(7, Math.round(ah * 0.01)))
    .sort((a, b) => a - b);
  const refinedMedianLineH =
    splitHeights.length > 0
      ? Math.min(Math.round(ah * 0.08), splitHeights[Math.floor(splitHeights.length / 2)])
      : typicalLineH;

  const scriptBands =
    splitBodyBands.length > 0 ? splitBodyBands : bodyBands.length > 0 ? bodyBands : validBands;
  const metrics = classifyRegionScriptMetrics(bin, aw, ah, scriptBands, refinedMedianLineH);

  let detectedImageScript: DetectedImageScript = "unknown";
  if (metrics.componentCount >= 6) {
    const hasCursiveWideShare = metrics.wideLigatureShare >= 0.08;
    const isStemDominatedLatin =
      (metrics.dotShare < 0.16 &&
        metrics.narrowStemShare >= Math.max(0.42, metrics.wideLigatureShare * 2.4)) ||
      (metrics.dotShare < 0.18 &&
        metrics.narrowStemShare >= Math.max(0.58, metrics.wideLigatureShare * 2.5));
    if (
      isStemDominatedLatin ||
      (!hasCursiveWideShare && metrics.narrowStemShare >= 0.35 && metrics.latinScore >= 32)
    ) {
      detectedImageScript = "latin";
    } else if (
      metrics.arabicScore >= metrics.latinScore + 12 &&
      metrics.dotShare >= 0.15 &&
      hasCursiveWideShare
    ) {
      detectedImageScript = "arabic_script";
    } else if (
      metrics.latinScore >= metrics.arabicScore + 14 &&
      metrics.dotShare < 0.18
    ) {
      detectedImageScript = "latin";
    } else if (
      metrics.latinScore >= 42 &&
      (metrics.dotShare < 0.11 || (metrics.arabicScore < 35 && metrics.dotShare < 0.22)) &&
      metrics.wideLigatureShare < 0.18
    ) {
      detectedImageScript = "latin";
    } else if (metrics.arabicScore >= 34 && metrics.latinScore >= 34 && metrics.dotShare >= 0.16) {
      detectedImageScript = "mixed";
    } else if (metrics.dotShare >= 0.18 && hasCursiveWideShare) {
      detectedImageScript = "arabic_script";
    } else if (metrics.wideLigatureShare >= 0.14) {
      detectedImageScript = "arabic_script";
    } else {
      detectedImageScript = "latin";
    }
  }

  // Two-column layout detector (e.g. page25 Table of Contents or dual-column Islamic indices)
  let hasTwoColumns = false;
  let columnSplitX: number | undefined;
  const wideInteriorBands = splitBodyBands.filter(
    (b) =>
      b.y0 >= ah * 0.12 &&
      b.y1 <= ah * 0.94 &&
      b.y1 - b.y0 + 1 >= 6 &&
      b.y1 - b.y0 + 1 <= Math.round(ah * 0.12) &&
      b.x1 - b.x0 + 1 >= aw * 0.48
  );
  if (wideInteriorBands.length >= 6) {
    const searchStart = Math.round(aw * 0.36);
    const searchEnd = Math.round(aw * 0.64);
    const gutterHalf = Math.max(4, Math.round(aw * 0.01));
    let bestCx = -1;
    let bestGutterBands = 0;

    for (let cx = searchStart; cx <= searchEnd; cx += 2) {
      let gStart = Math.max(0, cx - gutterHalf);
      let gEnd = Math.min(aw - 1, cx + gutterHalf);
      let bandsWithGutter = 0;

      for (const b of wideInteriorBands) {
        if (b.x0 > gStart - Math.round(aw * 0.08) || b.x1 < gEnd + Math.round(aw * 0.08)) {
          continue;
        }
        // Count vertical columns inside [gStart..gEnd] that contain non-rule ink across this band
        const bh = b.y1 - b.y0 + 1;
        let nonRuleInkCols = 0;
        let thickInkPixels = 0;
        for (let x = gStart; x <= gEnd; x++) {
          let colInk = 0;
          for (let y = b.y0; y <= b.y1; y++) {
            if (bin[y * aw + x]) colInk++;
          }
          // Ignore 1-3px continuous vertical table divider border line when checking whitespace gutter
          if (colInk > 0 && colInk < Math.max(3, Math.floor(bh * 0.85))) {
            nonRuleInkCols++;
            thickInkPixels += colInk;
          }
        }
        if (nonRuleInkCols <= 1 && thickInkPixels <= 2) {
          bandsWithGutter++;
        }
      }

      if (bandsWithGutter > bestGutterBands) {
        bestGutterBands = bandsWithGutter;
        bestCx = cx;
      }
    }

    if (
      bestCx > 0 &&
      bestGutterBands >= Math.max(6, Math.ceil(wideInteriorBands.length * 0.65))
    ) {
      let leftInk = 0;
      let rightInk = 0;
      for (const b of wideInteriorBands) {
        for (let y = b.y0; y <= b.y1; y++) {
          const off = y * aw;
          for (let x = b.x0; x <= b.x1; x++) {
            if (bin[off + x]) {
              if (x < bestCx) leftInk++;
              else if (x > bestCx) rightInk++;
            }
          }
        }
      }
      const totalLrInk = Math.max(1, leftInk + rightInk);
      if (leftInk / totalLrInk >= 0.18 && rightInk / totalLrInk >= 0.18) {
        hasTwoColumns = true;
        columnSplitX = Math.round(bestCx / analysisScale);
      }
    }
  }

  // Estimate per-band dot density and font style for mixed Nastaliq + Naskh pages
  const invScale = 1 / analysisScale;
  const bandMeta: Array<{ compactRatio: number }> = [];
  const lineBands: LineBandBox[] = splitBodyBands.map((b) => {
    let dotDensity: number | undefined;
    let likelyFontStyle: LineBandBox["likelyFontStyle"] = "unknown";
    let compactRatio = 0;
    const bh = b.y1 - b.y0 + 1;
    if (bh >= 8 && bh <= Math.round(ah * 0.11) && b.x1 - b.x0 + 1 >= 24) {
      const comps = extractComponentsInRegion(bin, aw, ah, b.y0, b.y1, b.x0, b.x1);
      const localRef = Math.max(10, Math.min(refinedMedianLineH * 1.3, bh));
      let valid = 0;
      let dots = 0;
      let compactGlyphs = 0;
      for (const c of comps) {
        const cw = c.x1 - c.x0 + 1;
        const ch = c.y1 - c.y0 + 1;
        if (c.area <= 2 || (cw > aw * 0.45 && ch <= Math.max(4, localRef * 0.14))) continue;
        valid++;
        if (cw <= localRef * 0.34 && ch <= localRef * 0.34 && c.area <= localRef * localRef * 0.14) {
          dots++;
        } else if (cw <= localRef * 0.95 && ch <= localRef * 0.84) {
          compactGlyphs++;
        }
      }
      if (valid >= 8) {
        dotDensity = Number((dots / valid).toFixed(3));
        compactRatio = compactGlyphs / Math.max(1, valid - dots);
        likelyFontStyle = dotDensity >= 0.59 && compactRatio >= 0.56 ? "naskh" : "nastaliq";
      }
    }
    bandMeta.push({ compactRatio });
    return {
      y0: Math.max(0, Math.floor(b.y0 * invScale)),
      y1: Math.min(safeH - 1, Math.ceil((b.y1 + 1) * invScale) - 1),
      x0: Math.max(0, Math.floor(b.x0 * invScale)),
      x1: Math.min(safeW - 1, Math.ceil((b.x1 + 1) * invScale) - 1),
      inkPixels: Math.round(b.inkPixels * invScale * invScale),
      likelyFontStyle,
      dotDensity,
    };
  });

  // Smooth single-band Nastaliq dip flanked closely by Naskh bands on both sides
  for (let i = 1; i < lineBands.length - 1; i++) {
    if (
      lineBands[i].likelyFontStyle === "nastaliq" &&
      lineBands[i - 1].likelyFontStyle === "naskh" &&
      lineBands[i + 1].likelyFontStyle === "naskh" &&
      (lineBands[i].dotDensity || 0) >= 0.5 &&
      bandMeta[i].compactRatio >= 0.5
    ) {
      lineBands[i].likelyFontStyle = "naskh";
    }
  }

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
    hasTwoColumns,
    columnSplitX,
    width: safeW,
    height: safeH,
  };
}
