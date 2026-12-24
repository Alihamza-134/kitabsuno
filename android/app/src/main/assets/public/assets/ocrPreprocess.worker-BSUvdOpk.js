(function() {
	// src/lib/ocrImageAnalyzer.ts
	function extractComponentsInRegion(bin, width, height, yStart, yEnd, xStart = 0, xEnd = width - 1) {
		const yMin = Math.max(0, yStart);
		const yMax = Math.min(height - 1, yEnd);
		const xMin = Math.max(0, xStart);
		const xMax = Math.min(width - 1, xEnd);
		const regionH = yMax - yMin + 1;
		const regionW = xMax - xMin + 1;
		if (regionH <= 0 || regionW <= 0) return [];
		const visited = new Uint8Array(regionH * regionW);
		const queue = new Int32Array(regionH * regionW);
		const components = [];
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
				if (area >= 2) components.push({
					x0: cx0,
					y0: cy0,
					x1: cx1,
					y1: cy1,
					area
				});
			}
		}
		return components;
	}
	function classifyRegionScriptMetrics(bin, width, height, bands, medianBandHeight) {
		if (bands.length === 0) return {
			arabicScore: 0,
			latinScore: 0,
			dotShare: 0,
			wideLigatureShare: 0,
			narrowStemShare: 0,
			componentCount: 0
		};
		const refH = Math.max(12, medianBandHeight);
		let totalComps = 0;
		let dotComps = 0;
		let wideLigatures = 0;
		let narrowStems = 0;
		let nonDotComps = 0;
		const step = bands.length > 14 ? Math.ceil(bands.length / 14) : 1;
		for (let i = 0; i < bands.length; i += step) {
			const b = bands[i];
			const bandH = Math.max(10, b.y1 - b.y0 + 1);
			const comps = extractComponentsInRegion(bin, width, height, b.y0, b.y1, b.x0, b.x1);
			const filtered = [];
			const bandHeights = [];
			for (const c of comps) {
				const cw = c.x1 - c.x0 + 1;
				const ch = c.y1 - c.y0 + 1;
				const fillRatio = c.area / Math.max(1, cw * ch);
				if (c.area <= 2 || cw > width * .45 && ch <= Math.max(4, refH * .14) || cw >= Math.max(24, refH * 3) && ch >= Math.max(16, refH * .85) && fillRatio >= .48 || cw > width * .5 && ch > bandH * .7 && fillRatio < .28) continue;
				filtered.push(c);
				if (ch >= Math.max(5, Math.min(8, Math.round(bandH * .25))) && ch <= bandH * .96 && cw < width * .35) bandHeights.push(ch);
			}
			bandHeights.sort((x, y) => x - y);
			const bandBodyH = bandHeights.length >= 4 ? bandHeights[Math.min(bandHeights.length - 1, Math.floor(bandHeights.length * .65))] : bandH;
			const localRef = Math.max(7, Math.min(refH * 1.35, Math.max(Math.min(refH * .7, bandBodyH * 1.15), bandBodyH)));
			for (const c of filtered) {
				const cw = c.x1 - c.x0 + 1;
				const ch = c.y1 - c.y0 + 1;
				totalComps++;
				if (cw <= localRef * .34 && ch <= localRef * .34 && c.area <= localRef * localRef * .14) dotComps++;
				else {
					nonDotComps++;
					const aspect = cw / Math.max(1, ch);
					if (cw >= localRef * .92 || aspect >= 1.65 && cw >= localRef * .68) wideLigatures++;
					else if (ch >= localRef * .36 && ch <= localRef * 1.25 && aspect >= .25 && aspect <= 1.25 && cw <= localRef * .85) narrowStems++;
				}
			}
		}
		if (totalComps < 6) return {
			arabicScore: 0,
			latinScore: 0,
			dotShare: 0,
			wideLigatureShare: 0,
			narrowStemShare: 0,
			componentCount: totalComps
		};
		const dotShare = dotComps / totalComps;
		const safeNonDot = Math.max(1, nonDotComps);
		const wideLigatureShare = wideLigatures / safeNonDot;
		const narrowStemShare = narrowStems / safeNonDot;
		return {
			arabicScore: Math.max(0, Math.min(100, Math.round(Math.min(55, dotShare * 145) + Math.min(45, wideLigatureShare * 110) - Math.max(0, narrowStemShare - .78) * 60))),
			latinScore: Math.max(0, Math.min(100, Math.round(Math.min(55, narrowStemShare * 68) + (dotShare < .14 ? (.14 - dotShare) * 210 : 0) + (wideLigatureShare < .12 ? (.12 - wideLigatureShare) * 140 : 0)))),
			dotShare: Number(dotShare.toFixed(3)),
			wideLigatureShare: Number(wideLigatureShare.toFixed(3)),
			narrowStemShare: Number(narrowStemShare.toFixed(3)),
			componentCount: totalComps
		};
	}
	/**
	* Pure pixel-buffer analyzer: works identically in WebView Canvas and headless Node benchmarks.
	* 1. Detects dark-background / light-ink inversion
	* 2. Segments horizontal line bands
	* 3. Identifies edge URL/watermark banners (e.g. colored "www.KitaboSunnat.com" header bar)
	* 4. Classifies primary body script ("arabic_script" vs "latin" vs "mixed") purely from ink geometry
	*/
	function analyzeImagePixelsForOcr(rgba, width, height) {
		const safeW = Math.max(1, width);
		const safeH = Math.max(1, height);
		const totalPixels = safeW * safeH;
		if (totalPixels < 64 || rgba.length < totalPixels * 4) return {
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
			height: safeH
		};
		const analysisScale = Math.min(1, 960 / Math.max(safeW, safeH));
		const aw = Math.max(32, Math.round(safeW * analysisScale));
		const ah = Math.max(32, Math.round(safeH * analysisScale));
		const aPixels = aw * ah;
		const lums = new Uint8Array(aPixels);
		const isColoredBg = new Uint8Array(aPixels);
		const hist = /* @__PURE__ */ new Uint32Array(256);
		for (let ay = 0; ay < ah; ay++) {
			const sRowOff = Math.min(safeH - 1, Math.floor(ay / analysisScale)) * safeW;
			const aRowOff = ay * aw;
			for (let ax = 0; ax < aw; ax++) {
				const idx = (sRowOff + Math.min(safeW - 1, Math.floor(ax / analysisScale))) * 4;
				const r = rgba[idx];
				const g = rgba[idx + 1];
				const b = rgba[idx + 2];
				const lum = Math.min(255, Math.max(0, Math.round(.299 * r + .587 * g + .114 * b)));
				lums[aRowOff + ax] = lum;
				hist[lum]++;
				if (Math.max(r, g, b) - Math.min(r, g, b) >= 28 && lum >= 75) isColoredBg[aRowOff + ax] = 1;
			}
		}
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
		const paperLum = shouldInvert ? 255 - medianLum : medianLum;
		const inkCutoff = Math.max(95, Math.min(198, Math.round(paperLum * .72)));
		const bin = new Uint8Array(aPixels);
		const rowInk = new Uint32Array(ah);
		const rowColorBg = new Uint32Array(ah);
		for (let ay = 0; ay < ah; ay++) {
			const off = ay * aw;
			let rInk = 0;
			let rCol = 0;
			for (let ax = 0; ax < aw; ax++) {
				if ((shouldInvert ? 255 - lums[off + ax] : lums[off + ax]) < inkCutoff) {
					bin[off + ax] = 1;
					rInk++;
				}
				if (isColoredBg[off + ax]) rCol++;
			}
			rowInk[ay] = rInk;
			rowColorBg[ay] = rCol;
		}
		const minRowInk = Math.max(2, Math.floor(aw * .0045));
		const mergeGap = Math.max(1, Math.round(ah * .0022));
		const rawBands = [];
		let inBand = false;
		let bStart = 0;
		let gapRun = 0;
		for (let ay = 0; ay < ah; ay++) if (rowInk[ay] >= minRowInk) {
			if (!inBand) {
				inBand = true;
				bStart = ay;
			}
			gapRun = 0;
		} else if (inBand) {
			gapRun++;
			if (gapRun > mergeGap) {
				const bEnd = ay - gapRun;
				rawBands.push({
					y0: bStart,
					y1: bEnd,
					x0: aw,
					x1: 0,
					inkPixels: 0,
					coloredBgPixels: 0
				});
				inBand = false;
			}
		}
		if (inBand) rawBands.push({
			y0: bStart,
			y1: ah - 1,
			x0: aw,
			x1: 0,
			inkPixels: 0,
			coloredBgPixels: 0
		});
		const validBands = [];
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
				for (let ax = 0; ax < aw; ax++) if (bin[off + ax]) {
					inkSum++;
					if (ax < x0) x0 = ax;
					if (ax > x1) x1 = ax;
				}
			}
			if (inkSum < Math.max(8, Math.round(bh * 1.35))) continue;
			if (x1 - x0 + 1 < Math.max(4, Math.round(aw * .025)) && inkSum < Math.round(ah * .14)) continue;
			validBands.push({
				y0: b.y0,
				y1: b.y1,
				x0,
				x1,
				inkPixels: inkSum,
				coloredBgPixels: colSum
			});
		}
		const bandHeights = validBands.map((b) => b.y1 - b.y0 + 1).sort((a, b) => a - b);
		const plausibleLineHeights = bandHeights.filter((bh) => bh >= Math.max(8, Math.round(ah * .012)) && bh <= Math.round(ah * .078));
		const typicalLineH = plausibleLineHeights.length > 0 ? plausibleLineHeights[Math.floor(plausibleLineHeights.length / 2)] : bandHeights.length > 0 ? Math.min(Math.round(ah * .042), Math.max(Math.round(ah * .032), bandHeights[0])) : Math.round(ah * .036);
		const maskedIndices = /* @__PURE__ */ new Set();
		const maskedBands = [];
		const checkEdgeWatermarkBand = (idx, role) => {
			const b = validBands[idx];
			if (!b) return;
			const bandH = b.y1 - b.y0 + 1;
			if (bandH > ah * .06) return;
			const bandStats = classifyRegionScriptMetrics(bin, aw, ah, [b], bandH);
			const chromaRatio = b.coloredBgPixels / Math.max(1, b.inkPixels);
			const isLatinOnlyEdge = bandStats.componentCount >= 4 && bandStats.latinScore >= 24 && bandStats.latinScore >= bandStats.arabicScore + 18 && bandStats.dotShare <= .14 && bandStats.wideLigatureShare <= .16;
			const isChromaticEdgeUrlBanner = bandH <= ah * .045 && chromaRatio >= .22 && (role === "top_watermark" && b.y1 <= ah * .055 && (bandStats.latinScore >= 14 && bandStats.latinScore + 8 >= bandStats.arabicScore || b.y1 <= ah * .032 && chromaRatio >= .35) || role === "bottom_watermark" && b.y0 >= ah * .955 && chromaRatio >= .35);
			if (isLatinOnlyEdge || isChromaticEdgeUrlBanner) {
				const clampedTopPct = Math.max(0, Number((b.y0 / ah * 100).toFixed(1)));
				const clampedHeightPct = Math.min(6, Number(((bandH + 2) / ah * 100).toFixed(1)));
				maskedIndices.add(idx);
				maskedBands.push({
					role,
					topPct: clampedTopPct,
					heightPct: clampedHeightPct,
					reason: isLatinOnlyEdge ? "edge_latin_only_strip" : "edge_chromatic_watermark_strip"
				});
			}
		};
		if (validBands.length >= 2) {
			if (validBands[0].y1 <= ah * .06) checkEdgeWatermarkBand(0, "top_watermark");
			const lastIdx = validBands.length - 1;
			if (validBands[lastIdx].y0 >= ah * .94) checkEdgeWatermarkBand(lastIdx, "bottom_watermark");
		}
		const bodyBands = validBands.filter((_, idx) => !maskedIndices.has(idx));
		const splitBodyBands = [];
		const valleyHeightTrigger = Math.max(12, Math.round(typicalLineH * 1.32));
		for (const b of bodyBands) {
			if (b.y1 - b.y0 + 1 <= valleyHeightTrigger) {
				splitBodyBands.push(b);
				continue;
			}
			let rowSumInk = 0;
			let activeRows = 0;
			for (let y = b.y0; y <= b.y1; y++) if (rowInk[y] > 0) {
				rowSumInk += rowInk[y];
				activeRows++;
			}
			const meanRowInk = activeRows > 0 ? rowSumInk / activeRows : 0;
			const bandW = Math.max(16, b.x1 - b.x0 + 1);
			const localMinInk = Math.max(3, Math.min(Math.floor(bandW * .068), Math.max(Math.floor(bandW * .032), Math.round(meanRowInk * .36))));
			let subStart = b.y0;
			const minSubH = Math.max(7, Math.round(typicalLineH * .52));
			for (let y = b.y0 + minSubH; y <= b.y1 - minSubH; y++) {
				const smoothed = (rowInk[y - 1] + rowInk[y] * 2 + rowInk[y + 1]) * .25;
				if (rowInk[y] <= localMinInk && smoothed <= localMinInk * 1.28 && rowInk[y] <= rowInk[y - 1] && rowInk[y] <= rowInk[y + 1]) {
					if (y - subStart >= minSubH) {
						let sx0 = b.x1;
						let sx1 = b.x0;
						let sInk = 0;
						for (let sy = subStart; sy <= y; sy++) {
							const off = sy * aw;
							for (let sx = b.x0; sx <= b.x1; sx++) if (bin[off + sx]) {
								sInk++;
								if (sx < sx0) sx0 = sx;
								if (sx > sx1) sx1 = sx;
							}
						}
						if (sInk >= 8 && sx1 >= sx0) splitBodyBands.push({
							y0: subStart,
							y1: y,
							x0: sx0,
							x1: sx1,
							inkPixels: sInk,
							coloredBgPixels: b.coloredBgPixels
						});
						subStart = y + 1;
						y += Math.max(2, Math.round(minSubH * .45));
					}
				}
			}
			if (b.y1 - subStart + 1 >= 4) {
				let sx0 = b.x1;
				let sx1 = b.x0;
				let sInk = 0;
				for (let sy = subStart; sy <= b.y1; sy++) {
					const off = sy * aw;
					for (let sx = b.x0; sx <= b.x1; sx++) if (bin[off + sx]) {
						sInk++;
						if (sx < sx0) sx0 = sx;
						if (sx > sx1) sx1 = sx;
					}
				}
				if (sInk >= 8 && sx1 >= sx0) splitBodyBands.push({
					y0: subStart,
					y1: b.y1,
					x0: sx0,
					x1: sx1,
					inkPixels: sInk,
					coloredBgPixels: b.coloredBgPixels
				});
			}
		}
		const extractInteriorSubs = (sb, fracL, fracR) => {
			const ix0 = Math.max(sb.x0, Math.round(aw * fracL));
			const ix1 = Math.min(sb.x1, Math.round(aw * fracR));
			if (ix1 - ix0 < 24) return [];
			const minInteriorInk = Math.max(2, Math.floor((ix1 - ix0 + 1) * .01));
			const subs = [];
			let inSub = false;
			let iStart = sb.y0;
			let iGap = 0;
			const pushSlice = (yStart, yEnd) => {
				if (yEnd - yStart + 1 < 4) return;
				let sx0 = ix1;
				let sx1 = ix0;
				let sInk = 0;
				for (let sy = yStart; sy <= yEnd; sy++) {
					const sOff = sy * aw;
					for (let sx = ix0; sx <= ix1; sx++) if (bin[sOff + sx]) {
						sInk++;
						if (sx < sx0) sx0 = sx;
						if (sx > sx1) sx1 = sx;
					}
				}
				if (sInk >= 8 && sx1 >= sx0) subs.push({
					y0: yStart,
					y1: yEnd,
					x0: sx0,
					x1: sx1,
					inkPixels: sInk,
					coloredBgPixels: 0
				});
			};
			for (let y = sb.y0; y <= sb.y1; y++) {
				const off = y * aw;
				let iInk = 0;
				for (let x = ix0; x <= ix1; x++) if (bin[off + x]) iInk++;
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
			if (inSub) pushSlice(iStart, sb.y1);
			return subs;
		};
		const refinedBodyBands = [];
		for (const sb of splitBodyBands) {
			if (sb.y1 - sb.y0 + 1 <= Math.round(ah * .14) || sb.x1 - sb.x0 + 1 < aw * .48) {
				refinedBodyBands.push(sb);
				continue;
			}
			let bestSubs = [];
			for (const [fL, fR] of [
				[.18, .82],
				[.26, .74],
				[.34, .66]
			]) {
				const proseSized = extractInteriorSubs(sb, fL, fR).filter((c) => {
					const ch = c.y1 - c.y0 + 1;
					return ch >= 5 && ch <= Math.round(ah * .15);
				});
				if (proseSized.length > bestSubs.length) bestSubs = proseSized;
				if (proseSized.length >= 4) break;
			}
			if (bestSubs.length >= 2) refinedBodyBands.push(...bestSubs);
			else refinedBodyBands.push(sb);
		}
		splitBodyBands.length = 0;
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
				if (gap >= 0 && gap <= Math.max(4, Math.round(typicalLineH * .18)) && (prevH < typicalLineH * .72 || currH < typicalLineH * .72) && combinedH <= Math.round(typicalLineH * 1.45) && xOv / minW >= .45) {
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
		const splitHeights = splitBodyBands.map((b) => b.y1 - b.y0 + 1).filter((bh) => bh >= Math.max(7, Math.round(ah * .01))).sort((a, b) => a - b);
		const refinedMedianLineH = splitHeights.length > 0 ? Math.min(Math.round(ah * .08), splitHeights[Math.floor(splitHeights.length / 2)]) : typicalLineH;
		const metrics = classifyRegionScriptMetrics(bin, aw, ah, splitBodyBands.length > 0 ? splitBodyBands : bodyBands.length > 0 ? bodyBands : validBands, refinedMedianLineH);
		let detectedImageScript = "unknown";
		if (metrics.componentCount >= 6) {
			const hasCursiveWideShare = metrics.wideLigatureShare >= .08;
			if (metrics.dotShare < .16 && metrics.narrowStemShare >= Math.max(.42, metrics.wideLigatureShare * 2.4) || metrics.dotShare < .18 && metrics.narrowStemShare >= Math.max(.58, metrics.wideLigatureShare * 2.5) || !hasCursiveWideShare && metrics.narrowStemShare >= .35 && metrics.latinScore >= 32) detectedImageScript = "latin";
			else if (metrics.arabicScore >= metrics.latinScore + 12 && metrics.dotShare >= .15 && hasCursiveWideShare) detectedImageScript = "arabic_script";
			else if (metrics.latinScore >= metrics.arabicScore + 14 && metrics.dotShare < .18) detectedImageScript = "latin";
			else if (metrics.latinScore >= 42 && (metrics.dotShare < .11 || metrics.arabicScore < 35 && metrics.dotShare < .22) && metrics.wideLigatureShare < .18) detectedImageScript = "latin";
			else if (metrics.arabicScore >= 34 && metrics.latinScore >= 34 && metrics.dotShare >= .16) detectedImageScript = "mixed";
			else if (metrics.dotShare >= .18 && hasCursiveWideShare) detectedImageScript = "arabic_script";
			else if (metrics.wideLigatureShare >= .14) detectedImageScript = "arabic_script";
			else detectedImageScript = "latin";
		}
		let hasTwoColumns = false;
		let columnSplitX;
		const wideInteriorBands = splitBodyBands.filter((b) => b.y0 >= ah * .12 && b.y1 <= ah * .94 && b.y1 - b.y0 + 1 >= 6 && b.y1 - b.y0 + 1 <= Math.round(ah * .12) && b.x1 - b.x0 + 1 >= aw * .48);
		if (wideInteriorBands.length >= 6) {
			const searchStart = Math.round(aw * .36);
			const searchEnd = Math.round(aw * .64);
			const gutterHalf = Math.max(4, Math.round(aw * .01));
			let bestCx = -1;
			let bestGutterBands = 0;
			for (let cx = searchStart; cx <= searchEnd; cx += 2) {
				let gStart = Math.max(0, cx - gutterHalf);
				let gEnd = Math.min(aw - 1, cx + gutterHalf);
				let bandsWithGutter = 0;
				for (const b of wideInteriorBands) {
					if (b.x0 > gStart - Math.round(aw * .08) || b.x1 < gEnd + Math.round(aw * .08)) continue;
					const bh = b.y1 - b.y0 + 1;
					let nonRuleInkCols = 0;
					let thickInkPixels = 0;
					for (let x = gStart; x <= gEnd; x++) {
						let colInk = 0;
						for (let y = b.y0; y <= b.y1; y++) if (bin[y * aw + x]) colInk++;
						if (colInk > 0 && colInk < Math.max(3, Math.floor(bh * .85))) {
							nonRuleInkCols++;
							thickInkPixels += colInk;
						}
					}
					if (nonRuleInkCols <= 1 && thickInkPixels <= 2) bandsWithGutter++;
				}
				if (bandsWithGutter > bestGutterBands) {
					bestGutterBands = bandsWithGutter;
					bestCx = cx;
				}
			}
			if (bestCx > 0 && bestGutterBands >= Math.max(6, Math.ceil(wideInteriorBands.length * .65))) {
				let leftInk = 0;
				let rightInk = 0;
				for (const b of wideInteriorBands) for (let y = b.y0; y <= b.y1; y++) {
					const off = y * aw;
					for (let x = b.x0; x <= b.x1; x++) if (bin[off + x]) {
						if (x < bestCx) leftInk++;
						else if (x > bestCx) rightInk++;
					}
				}
				const totalLrInk = Math.max(1, leftInk + rightInk);
				if (leftInk / totalLrInk >= .18 && rightInk / totalLrInk >= .18) {
					hasTwoColumns = true;
					columnSplitX = Math.round(bestCx / analysisScale);
				}
			}
		}
		const invScale = 1 / analysisScale;
		const bandMeta = [];
		const lineBands = splitBodyBands.map((b) => {
			let dotDensity;
			let likelyFontStyle = "unknown";
			let compactRatio = 0;
			const bh = b.y1 - b.y0 + 1;
			if (bh >= 8 && bh <= Math.round(ah * .11) && b.x1 - b.x0 + 1 >= 24) {
				const comps = extractComponentsInRegion(bin, aw, ah, b.y0, b.y1, b.x0, b.x1);
				const localRef = Math.max(10, Math.min(refinedMedianLineH * 1.3, bh));
				let valid = 0;
				let dots = 0;
				let compactGlyphs = 0;
				for (const c of comps) {
					const cw = c.x1 - c.x0 + 1;
					const ch = c.y1 - c.y0 + 1;
					if (c.area <= 2 || cw > aw * .45 && ch <= Math.max(4, localRef * .14)) continue;
					valid++;
					if (cw <= localRef * .34 && ch <= localRef * .34 && c.area <= localRef * localRef * .14) dots++;
					else if (cw <= localRef * .95 && ch <= localRef * .84) compactGlyphs++;
				}
				if (valid >= 8) {
					dotDensity = Number((dots / valid).toFixed(3));
					compactRatio = compactGlyphs / Math.max(1, valid - dots);
					likelyFontStyle = dotDensity >= .59 && compactRatio >= .56 ? "naskh" : "nastaliq";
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
				dotDensity
			};
		});
		for (let i = 1; i < lineBands.length - 1; i++) if (lineBands[i].likelyFontStyle === "nastaliq" && lineBands[i - 1].likelyFontStyle === "naskh" && lineBands[i + 1].likelyFontStyle === "naskh" && (lineBands[i].dotDensity || 0) >= .5 && bandMeta[i].compactRatio >= .5) lineBands[i].likelyFontStyle = "naskh";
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
			height: safeH
		};
	}
	// src/lib/ocrPreprocess.worker.ts
	/**
	* Removes long thin straight horizontal divider lines (e.g. footnote separator rules)
	* and straight vertical box-frame borders around callouts without touching curved calligraphy.
	* Returns footnoteDividerYPx if a lower-page horizontal footnote rule was detected.
	*/
	function suppressThinStraightRules(gray, width, height) {
		if (width < 120 || height < 120) return {};
		let footnoteDividerYPx;
		const minHorizRun = Math.max(72, Math.round(width * .25));
		const horizRows = [];
		for (let y = 0; y < height; y++) {
			const off = y * width;
			const rowDarkThresh = y <= 14 || y >= height - 15 ? 196 : 168;
			let run = 0;
			let maxRun = 0;
			for (let x = 0; x < width; x++) if (gray[off + x] < rowDarkThresh) {
				run++;
				if (run > maxRun) maxRun = run;
			} else run = 0;
			if (maxRun >= minHorizRun) horizRows.push(y);
		}
		let i = 0;
		while (i < horizRows.length) {
			let j = i;
			while (j + 1 < horizRows.length && horizRows[j + 1] <= horizRows[j] + 2) j++;
			const y0 = horizRows[i];
			const y1 = horizRows[j];
			const thickness = y1 - y0 + 1;
			const isOuterEdgeBand = y0 <= 14 || y1 >= height - 15;
			if (thickness <= (isOuterEdgeBand ? Math.max(8, Math.round(height * .008)) : Math.max(6, Math.round(height * .0055)))) {
				if (y0 >= height * .56 && y1 <= height * .935) {
					let inkBelow = 0;
					const scanEnd = Math.min(height - 2, Math.round(height * .96));
					for (let sy = y1 + 4; sy <= scanEnd; sy += 2) {
						const sOff = sy * width;
						for (let sx = Math.round(width * .08); sx < Math.round(width * .92); sx += 3) if (gray[sOff + sx] < 175) {
							inkBelow++;
							if (inkBelow >= 24) break;
						}
						if (inkBelow >= 24) break;
					}
					if (inkBelow >= 24) footnoteDividerYPx = y0 + y1 >> 1;
				}
				const clearThresh = isOuterEdgeBand ? 204 : 185;
				for (let y = Math.max(0, y0 - 1); y <= Math.min(height - 1, y1 + 1); y++) {
					const off = y * width;
					let runStart = -1;
					for (let x = 0; x <= width; x++) {
						const isInk = x < width && gray[off + x] < clearThresh;
						if (isInk && runStart === -1) runStart = x;
						else if (!isInk && runStart !== -1) {
							if (x - runStart >= minHorizRun * .72) gray.fill(255, off + runStart, off + x);
							runStart = -1;
						}
					}
				}
			}
			i = j + 1;
		}
		if (footnoteDividerYPx === void 0) {
			const winStart = Math.max(4, Math.round(height * .6));
			const winEnd = Math.min(height - 8, Math.round(height * .94));
			const minSkewedRun = Math.max(85, Math.round(width * .28));
			for (let y = winStart; y <= winEnd; y += 2) {
				let runStart = -1;
				for (let x = 0; x <= width; x++) {
					let hit = false;
					if (x < width) {
						for (let dy = 0; dy < 4 && y + dy < height; dy++) if (gray[(y + dy) * width + x] < 185) {
							hit = true;
							break;
						}
					}
					if (hit && runStart === -1) runStart = x;
					else if (!hit && runStart !== -1) {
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
							if (thinCols >= runLen * .78) {
								let inkBelow = 0;
								const scanEnd = Math.min(height - 2, Math.round(height * .96));
								for (let sy = y + 5; sy <= scanEnd; sy += 2) {
									const sOff = sy * width;
									for (let sx = Math.round(width * .08); sx < Math.round(width * .92); sx += 3) if (gray[sOff + sx] < 175) {
										inkBelow++;
										if (inkBelow >= 20) break;
									}
									if (inkBelow >= 20) break;
								}
								if (inkBelow >= 20) {
									footnoteDividerYPx = y + 2;
									for (let rx = runStart; rx < x; rx++) {
										let colInk = 0;
										for (let dy = -1; dy <= 5; dy++) {
											const sy = y + dy;
											if (sy >= 0 && sy < height && gray[sy * width + rx] < 185) colInk++;
										}
										if (colInk <= 3) for (let dy = 0; dy < 4 && y + dy < height; dy++) gray[(y + dy) * width + rx] = 255;
									}
									break;
								}
							}
						}
						runStart = -1;
					}
				}
				if (footnoteDividerYPx !== void 0) break;
			}
		}
		const minVertRun = Math.max(90, Math.round(height * .14));
		const halfW = Math.max(5, Math.min(12, Math.round(width * .005)));
		for (let x = 0; x < width; x++) {
			const isOuterCol = x <= 14 || x >= width - 15;
			const colDarkThresh = isOuterCol ? 202 : 172;
			const reqRun = isOuterCol ? Math.max(60, Math.round(height * .22)) : minVertRun;
			let run = 0;
			let runStart = -1;
			for (let y = 0; y <= height; y++) if (y < height && gray[y * width + x] < colDarkThresh) {
				if (runStart === -1) runStart = y;
				run++;
			} else if (runStart !== -1) {
				if (run >= reqRun) {
					let leftEmpty = 0;
					let rightEmpty = 0;
					const step = Math.max(1, Math.floor(run / 20));
					let checked = 0;
					for (let sy = runStart; sy < y; sy += step) {
						checked++;
						if (x - halfW < 0 || gray[sy * width + x - halfW] >= 204) leftEmpty++;
						if (x + halfW >= width || gray[sy * width + x + halfW] >= 204) rightEmpty++;
					}
					if (checked >= 10 && (leftEmpty >= checked * .8 || rightEmpty >= checked * .8)) {
						const clearT = isOuterCol ? 208 : 195;
						for (let sy = runStart; sy < y; sy++) {
							const rowOff = sy * width;
							let lx = x;
							while (lx > Math.max(0, x - halfW) && gray[rowOff + lx - 1] < clearT) lx--;
							let rx = x;
							while (rx < Math.min(width - 1, x + halfW) && gray[rowOff + rx + 1] < clearT) rx++;
							if (rx - lx <= halfW * 2) for (let px = lx; px <= rx; px++) gray[rowOff + px] = 255;
						}
					}
				}
				run = 0;
				runStart = -1;
			}
		}
		return { footnoteDividerYPx };
	}
	function applyUnsharpAndSoftContrast(src, width, height, amount = .48) {
		const out = new Uint8Array(width * height);
		const hist = /* @__PURE__ */ new Uint32Array(256);
		const step = Math.max(1, Math.floor(width * height / 4e4));
		let totalSamples = 0;
		for (let i = 0; i < src.length; i += step) {
			hist[src[i]]++;
			totalSamples++;
		}
		let p04 = 28;
		let p88 = 232;
		let cum = 0;
		const lowTarget = totalSamples * .04;
		const highTarget = totalSamples * .88;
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
				const blur = (intg[r1 + x1 + 1] - intg[r0 + x1 + 1] - intg[r1 + x0] + intg[r0 + x0]) / area;
				const c = src[rowOff + x];
				const sharpened = Math.max(0, Math.min(255, c + amount * (c - blur)));
				if (sharpened >= whiteCeil) out[rowOff + x] = 255;
				else {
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
	function preprocessRgbaForOcr(inputRgba, width, height, options = {}) {
		const safeW = Math.max(1, Math.floor(width));
		const safeH = Math.max(1, Math.floor(height));
		const metricProfile = options.metricProfile || "nastaliq";
		const skipWatermarks = Boolean(options.skipWatermarks);
		const binarize = (options.enhanceMode || (options.binarize === false ? "soft_contrast" : "adaptive_binary")) === "adaptive_binary";
		const suppressRules = options.suppressBoxRules !== false;
		const doDeskew = options.deskew !== false;
		const doCrop = options.cropMargins !== false;
		const preAnalysis = analyzeImagePixelsForOcr(inputRgba, safeW, safeH);
		const pixelCount = safeW * safeH;
		const lums = new Uint8Array(pixelCount);
		for (let p = 0, i = 0; p < pixelCount; p++, i += 4) {
			const r = inputRgba[i];
			const g = inputRgba[i + 1];
			const b = inputRgba[i + 2];
			let lum;
			if (preAnalysis.isDarkBackgroundInverted) lum = 255 - Math.round(.299 * r + .587 * g + .114 * b);
			else {
				const minC = r < g ? r < b ? r : b : g < b ? g : b;
				const maxC = r > g ? r > b ? r : b : g > b ? g : b;
				const chroma = maxC - minC;
				if (minC >= 182 && chroma >= 14) lum = 255;
				else if (minC >= 105 && maxC >= 140 && chroma >= 14) lum = Math.min(255, Math.round(minC / 182 * 235));
				else lum = Math.round(.299 * r + .587 * g + .114 * b);
			}
			lums[p] = lum;
		}
		if (skipWatermarks && preAnalysis.maskedBands.length > 0) for (const band of preAnalysis.maskedBands) {
			const yStart = Math.max(0, Math.floor(band.topPct / 100 * safeH) - 1);
			const maxStripPx = Math.ceil(safeH * .065);
			const yEnd = Math.min(safeH - 1, yStart + Math.min(maxStripPx, Math.ceil(band.heightPct / 100 * safeH) + 2));
			for (let y = yStart; y <= yEnd; y++) lums.fill(255, y * safeW, (y + 1) * safeW);
		}
		else if (!preAnalysis.isDarkBackgroundInverted) {
			const edgeLimit = Math.min(safeH, Math.round(safeH * .018));
			for (let y = 0; y < edgeLimit; y++) {
				let chrom = 0;
				let dark = 0;
				for (let x = 0; x < safeW; x++) {
					const o = (y * safeW + x) * 4;
					const r = inputRgba[o];
					const g = inputRgba[o + 1];
					const b = inputRgba[o + 2];
					const max = r > g ? r > b ? r : b : g > b ? g : b;
					if (max - (r < g ? r < b ? r : b : g < b ? g : b) >= 20 && max < 245) chrom++;
					if (lums[y * safeW + x] < 225) dark++;
				}
				if (dark > 0 && chrom >= Math.max(3, dark * .3)) lums.fill(255, y * safeW, (y + 1) * safeW);
			}
		}
		if (suppressRules) suppressThinStraightRules(lums, safeW, safeH);
		const lumsHist = /* @__PURE__ */ new Uint32Array(256);
		const histStep = Math.max(1, Math.floor(pixelCount / 4e4));
		let histTotal = 0;
		for (let p = 0; p < pixelCount; p += histStep) {
			lumsHist[lums[p]]++;
			histTotal++;
		}
		let p80 = 242;
		let cumPaper = 0;
		const targetP80 = histTotal * .8;
		for (let v = 0; v < 256; v++) {
			cumPaper += lumsHist[v];
			if (cumPaper >= targetP80) {
				p80 = Math.max(170, v);
				break;
			}
		}
		const paperFloor = Math.max(140, Math.round(p80 * .72));
		const cols = 16;
		const rows = 20;
		const bgGrid = /* @__PURE__ */ new Float32Array(320);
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
			const fy = Math.max(0, Math.min(19, (y + .5) * rows / safeH - .5));
			const gy0 = Math.floor(fy);
			const gy1 = Math.min(19, gy0 + 1);
			const ty = fy - gy0;
			const rowOff = y * safeW;
			for (let x = 0; x < safeW; x++) {
				const fx = Math.max(0, Math.min(15, (x + .5) * cols / safeW - .5));
				const gx0 = Math.floor(fx);
				const gx1 = Math.min(15, gx0 + 1);
				const tx = fx - gx0;
				const bg00 = bgGrid[gy0 * cols + gx0];
				const bg10 = bgGrid[gy0 * cols + gx1];
				const bg01 = bgGrid[gy1 * cols + gx0];
				const bg11 = bgGrid[gy1 * cols + gx1];
				const topBg = bg00 * (1 - tx) + bg10 * tx;
				const botBg = bg01 * (1 - tx) + bg11 * tx;
				const bg = Math.max(135, topBg * (1 - ty) + botBg * ty);
				const ratio = lums[rowOff + x] / bg * 255;
				normalized[rowOff + x] = Math.min(255, Math.max(0, Math.round(ratio)));
			}
		}
		let processed = new Uint8Array(pixelCount);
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
			const halfWin = Math.max(14, Math.round(Math.min(safeW, safeH) * (metricProfile === "nastaliq" ? .022 : .019)));
			const sauvolaK = metricProfile === "nastaliq" ? .18 : .22;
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
					const sum = integral[r1 + x1 + 1] - integral[r0 + x1 + 1] - integral[r1 + x0] + integral[r0 + x0];
					const sumSq = integralSq[r1 + x1 + 1] - integralSq[r0 + x1 + 1] - integralSq[r1 + x0] + integralSq[r0 + x0];
					const localMean = sum / count;
					const localVar = Math.max(0, sumSq / count - localMean * localMean);
					const sauvolaThresh = localMean * (1 + sauvolaK * (Math.sqrt(localVar) / sauvolaR - 1));
					const px = normalized[rowOff + x];
					const contrastDropReq = Math.max(10, localMean * .065);
					if (px < Math.min(212, sauvolaThresh) && px < localMean - contrastDropReq) processed[rowOff + x] = Math.min(64, Math.round(px * .34));
					else processed[rowOff + x] = 255;
				}
			}
		} else processed = applyUnsharpAndSoftContrast(normalized, safeW, safeH, metricProfile === "nastaliq" ? .3 : .26);
		if (safeW >= 16 && safeH >= 16) for (let y = 1; y < safeH - 1; y++) {
			const rowOff = y * safeW;
			const prevOff = (y - 1) * safeW;
			const nextOff = (y + 1) * safeW;
			for (let x = 1; x < safeW - 1; x++) {
				if (processed[rowOff + x] >= 185) continue;
				if (processed[prevOff + x - 1] >= 218 && processed[prevOff + x] >= 218 && processed[prevOff + x + 1] >= 218 && processed[rowOff + x - 1] >= 218 && processed[rowOff + x + 1] >= 218 && processed[nextOff + x - 1] >= 218 && processed[nextOff + x] >= 218 && processed[nextOff + x + 1] >= 218) processed[rowOff + x] = 255;
			}
		}
		if (binarize && safeW >= 1500 && safeH >= 1500) for (let y = 1; y < safeH - 2; y++) {
			const rM1 = (y - 1) * safeW;
			const r0 = y * safeW;
			const r1 = (y + 1) * safeW;
			const r2 = (y + 2) * safeW;
			for (let x = 1; x < safeW - 2; x++) {
				if (processed[r0 + x] >= 180) continue;
				if (processed[rM1 + x - 1] >= 220 && processed[rM1 + x] >= 220 && processed[rM1 + x + 1] >= 220 && processed[rM1 + x + 2] >= 220 && processed[r0 + x - 1] >= 220 && processed[r0 + x + 2] >= 220 && processed[r1 + x - 1] >= 220 && processed[r1 + x + 2] >= 220 && processed[r2 + x - 1] >= 220 && processed[r2 + x] >= 220 && processed[r2 + x + 1] >= 220 && processed[r2 + x + 2] >= 220) {
					processed[r0 + x] = 255;
					processed[r0 + x + 1] = 255;
					processed[r1 + x] = 255;
					processed[r1 + x + 1] = 255;
				}
			}
		}
		let detectedFootnoteDividerYPx;
		if (suppressRules) detectedFootnoteDividerYPx = suppressThinStraightRules(processed, safeW, safeH).footnoteDividerYPx;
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
			const cx = sw * .5;
			const cy = sh * .5;
			let bestScore = -1;
			for (let deg = -6; deg <= 6.001; deg += .5) {
				const rad = deg * Math.PI / 180;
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
				for (let r = 0; r < sh; r++) score += rowSums[r] * rowSums[r];
				if (score > bestScore) {
					bestScore = score;
					skewDeg = deg;
				}
			}
			if (Math.abs(skewDeg) >= .75) {
				const rotated = new Uint8Array(pixelCount);
				rotated.fill(255);
				const rad = -skewDeg * Math.PI / 180;
				const cos = Math.cos(rad);
				const sin = Math.sin(rad);
				const cxFull = safeW * .5;
				const cyFull = safeH * .5;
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
							const val = (p00 * (1 - tx) + p10 * tx) * (1 - ty) + (p01 * (1 - tx) + p11 * tx) * ty;
							rotated[dOff + x] = Math.min(255, Math.max(0, Math.round(val)));
						}
					}
				}
				processed = rotated;
			}
		}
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
				for (let x = 0; x < safeW; x += 2) if (processed[rOff + x] < 190) {
					if (x < minX) minX = x;
					if (x > maxX) maxX = x;
					if (y < minY) minY = y;
					if (y > maxY) maxY = y;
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
		const postAnalysis = analyzeImagePixelsForOcr(outRgba, outW, outH);
		const shiftedFootnoteDividerYPx = detectedFootnoteDividerYPx !== void 0 ? detectedFootnoteDividerYPx - cropY0 + quietPad : void 0;
		const validFootnoteDividerYPx = shiftedFootnoteDividerYPx !== void 0 && shiftedFootnoteDividerYPx >= Math.round(outH * .45) && shiftedFootnoteDividerYPx < outH - 8 ? shiftedFootnoteDividerYPx : void 0;
		return {
			rgba: outRgba,
			width: outW,
			height: outH,
			analysis: {
				...postAnalysis,
				detectedImageScript: postAnalysis.detectedImageScript !== "unknown" ? postAnalysis.detectedImageScript : preAnalysis.detectedImageScript,
				arabicScriptScore: postAnalysis.detectedImageScript !== "unknown" ? postAnalysis.arabicScriptScore : preAnalysis.arabicScriptScore,
				latinScriptScore: postAnalysis.detectedImageScript !== "unknown" ? postAnalysis.latinScriptScore : preAnalysis.latinScriptScore,
				isDarkBackgroundInverted: preAnalysis.isDarkBackgroundInverted,
				maskedBands: preAnalysis.maskedBands,
				footnoteDividerYPx: validFootnoteDividerYPx
			},
			skewDeg,
			croppedMarginPx: {
				top: cropY0,
				bottom: safeH - 1 - cropY1,
				left: cropX0,
				right: safeW - 1 - cropX1
			},
			originOffsetPx: {
				x: cropX0 - quietPad,
				y: cropY0 - quietPad
			},
			uncroppedSize: {
				width: safeW,
				height: safeH
			}
		};
	}
	if (typeof self !== "undefined" && typeof window === "undefined") self.onmessage = (ev) => {
		const { id, buffer, width, height, options } = ev.data;
		try {
			const res = preprocessRgbaForOcr(new Uint8ClampedArray(buffer), width, height, options);
			const transferBuf = res.rgba.buffer.slice(res.rgba.byteOffset, res.rgba.byteOffset + res.rgba.byteLength);
			self.postMessage({
				id,
				ok: true,
				buffer: transferBuf,
				width: res.width,
				height: res.height,
				analysis: res.analysis,
				skewDeg: res.skewDeg,
				croppedMarginPx: res.croppedMarginPx,
				originOffsetPx: res.originOffsetPx,
				uncroppedSize: res.uncroppedSize
			}, [transferBuf]);
		} catch (err) {
			self.postMessage({
				id,
				ok: false,
				error: err instanceof Error ? err.message : "Preprocess worker error"
			});
		}
	};
})();
