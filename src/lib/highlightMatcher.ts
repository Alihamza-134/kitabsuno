import { normalizeIndicDigitsToAscii } from "./textProcessor";
import { normalizeRtlDictToken } from "./ocrQualityGate";

export interface HighlightTextBox {
  str: string;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

function normalizeHighlightToken(raw: string): string {
  const asciiDigits = normalizeIndicDigitsToAscii(raw || "").trim();
  if (!asciiDigits) return "";
  if (/[\u0600-\u06FF\uFB50-\uFEFF]/.test(asciiDigits)) {
    const rtl = normalizeRtlDictToken(asciiDigits);
    const digits = asciiDigits.replace(/[^\d]/g, "");
    return rtl || digits;
  }
  return asciiDigits.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
}

function tokensFuzzyMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen >= 3 && (a.includes(b) || b.includes(a)) && minLen / maxLen >= 0.65) {
    return true;
  }
  if (minLen >= 4) {
    const gramsA = new Set<string>();
    for (let i = 0; i < a.length - 1; i++) gramsA.add(a.slice(i, i + 2));
    let shared = 0;
    const totalB = Math.max(1, b.length - 1);
    for (let i = 0; i < b.length - 1; i++) {
      if (gramsA.has(b.slice(i, i + 2))) shared++;
    }
    const dice = (2 * shared) / Math.max(1, gramsA.size + totalB);
    return dice >= 0.66;
  }
  return false;
}

export function computeSentenceHighlightBoxes(
  sourceBoxes: HighlightTextBox[],
  activeSentenceText?: string,
  activeWordText?: string
): { lineBoxes: HighlightTextBox[]; wordBoxes: HighlightTextBox[] } {
  if (sourceBoxes.length === 0 || !activeSentenceText) {
    return { lineBoxes: [], wordBoxes: [] };
  }

  const sentenceTokens = activeSentenceText
    .split(/\s+/)
    .map(normalizeHighlightToken)
    .filter((tok) => tok.length >= 2 || /^\d+$/.test(tok));

  if (sentenceTokens.length === 0) {
    return { lineBoxes: [], wordBoxes: [] };
  }

  const cleanWord = normalizeHighlightToken(activeWordText || "");

  // Group boxes into visual horizontal lines ordered top-to-bottom
  const sortedBoxes = [...sourceBoxes].sort((a, b) => a.topPct - b.topPct);
  const heights = sortedBoxes
    .map((b) => Math.max(1.0, b.heightPct))
    .sort((a, b) => a - b);
  const medianH = heights.length > 0 ? heights[Math.floor(heights.length / 2)] : 2.5;
  const mergeTol = Math.max(1.8, Math.min(4.0, medianH * 0.68));

  const lines: Array<{
    centerY: number;
    boxes: HighlightTextBox[];
    normTokens: string[];
  }> = [];

  for (const box of sortedBoxes) {
    const centerY = box.topPct + box.heightPct * 0.5;
    let bestLine: (typeof lines)[number] | null = null;
    let bestDist = Infinity;
    for (const l of lines) {
      const dist = Math.abs(l.centerY - centerY);
      if (dist <= mergeTol && dist < bestDist) {
        bestDist = dist;
        bestLine = l;
      }
    }
    const norm = normalizeHighlightToken(box.str);
    if (bestLine) {
      bestLine.boxes.push(box);
      if (norm) bestLine.normTokens.push(norm);
      const count = bestLine.boxes.length;
      bestLine.centerY = (bestLine.centerY * (count - 1) + centerY) / count;
    } else {
      lines.push({
        centerY,
        boxes: [box],
        normTokens: norm ? [norm] : [],
      });
    }
  }

  lines.sort((a, b) => a.centerY - b.centerY);

  // Deduplicate unique weighted target tokens from the spoken sentence
  const tokenWeights = new Map<string, number>();
  for (const tok of sentenceTokens) {
    const w = tok.length >= 4 ? 3.0 : tok.length === 3 ? 1.8 : 0.65;
    tokenWeights.set(tok, Math.max(tokenWeights.get(tok) || 0, w));
  }
  const uniqueSentTokens = Array.from(tokenWeights.entries());
  const totalTargetWeight = uniqueSentTokens.reduce((s, [, w]) => s + w, 0);

  const lineHasSentenceHit = (lineIdx: number): boolean => {
    const lineToks = lines[lineIdx].normTokens;
    for (const [st] of uniqueSentTokens) {
      if (lineToks.some((lt) => tokensFuzzyMatch(lt, st))) return true;
    }
    return false;
  };

  // Search contiguous multi-line windows so we never light up unrelated paragraphs across the page
  const maxWindowLines = Math.max(
    1,
    Math.min(lines.length, Math.min(9, Math.ceil(sentenceTokens.length / 4) + 2))
  );

  let bestStart = -1;
  let bestEnd = -1;
  let bestScore = 0;

  for (let start = 0; start < lines.length; start++) {
    if (!lineHasSentenceHit(start)) continue;
    for (let len = 1; len <= maxWindowLines && start + len <= lines.length; len++) {
      const end = start + len - 1;
      if (len > 1 && !lineHasSentenceHit(end)) continue;

      const windowToks: string[] = [];
      let gapPenalty = 0;
      for (let k = start; k <= end; k++) {
        windowToks.push(...lines[k].normTokens);
        if (k > start) {
          const dy = lines[k].centerY - lines[k - 1].centerY;
          const normGap = dy / Math.max(1.5, medianH);
          if (normGap > 2.2) {
            gapPenalty += (normGap - 2.0) * 3.5;
          }
        }
      }

      let matchedWeight = 0;
      let matchedCount = 0;
      for (const [st, weight] of uniqueSentTokens) {
        if (windowToks.some((wt) => tokensFuzzyMatch(wt, st))) {
          matchedWeight += weight;
          matchedCount++;
        }
      }

      const activeWordBonus =
        cleanWord && windowToks.some((wt) => tokensFuzzyMatch(wt, cleanWord)) ? 1.5 : 0;
      const densityPenalty = Math.max(0, len - 1) * 1.15;
      const score = matchedWeight + activeWordBonus - densityPenalty - gapPenalty;

      if (matchedCount >= 1 && score > bestScore) {
        bestScore = score;
        bestStart = start;
        bestEnd = end;
      }
    }
  }

  if (bestStart === -1 || bestScore < Math.min(1.8, totalTargetWeight * 0.45)) {
    return { lineBoxes: [], wordBoxes: [] };
  }

  // Trim empty boundary lines cleanly if any crept in
  while (bestStart < bestEnd && !lineHasSentenceHit(bestStart)) bestStart++;
  while (bestEnd > bestStart && !lineHasSentenceHit(bestEnd)) bestEnd--;

  const matchedLines = lines.slice(bestStart, bestEnd + 1);
  const lineBoxes = matchedLines.flatMap((l) => l.boxes);

  let wordBoxes: HighlightTextBox[] = [];
  if (cleanWord) {
    wordBoxes = lineBoxes.filter(
      (b) => normalizeHighlightToken(b.str) === cleanWord
    );
    if (wordBoxes.length === 0) {
      wordBoxes = lineBoxes.filter((b) =>
        tokensFuzzyMatch(normalizeHighlightToken(b.str), cleanWord)
      );
    }
  }

  return { lineBoxes, wordBoxes };
}
