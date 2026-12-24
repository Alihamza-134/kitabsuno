import type { StyledTableCell, StyledTableData, StyledTableMerge } from "./rtlCanvasPdf";

interface ParsedXlsxBorderSide {
  style: string;
  color: string;
}

interface ParsedXlsxBorder {
  top?: ParsedXlsxBorderSide;
  right?: ParsedXlsxBorderSide;
  bottom?: ParsedXlsxBorderSide;
  left?: ParsedXlsxBorderSide;
}

interface ParsedXlsxFont {
  bold: boolean;
  italic: boolean;
  color?: string;
  sizePt?: number;
}

interface ParsedXlsxXf {
  fontId: number;
  fillId: number;
  borderId: number;
  hAlign?: "left" | "center" | "right";
  wrapText: boolean;
}

function normalizeArgbColor(rgb?: string | null): string | undefined {
  if (!rgb) return undefined;
  const clean = rgb.replace(/^#/, "").trim();
  if (clean.length === 8) {
    // ARGB -> RGB
    if (clean.startsWith("00")) return undefined; // transparent
    return `#${clean.slice(2)}`;
  }
  if (clean.length === 6) return `#${clean}`;
  return undefined;
}

function getBorderWidth(style?: string): number {
  if (!style || style === "none") return 0;
  if (style === "medium" || style === "mediumDashed") return 1.5;
  if (style === "thick" || style === "double") return 2.2;
  return 0.75;
}

function parseColorElement(el: Element | null, themeColors: string[]): string | undefined {
  if (!el) return undefined;
  const rgb = el.getAttribute("rgb");
  if (rgb) return normalizeArgbColor(rgb);
  const theme = el.getAttribute("theme");
  if (theme !== null) {
    const idx = Number(theme);
    if (Number.isFinite(idx) && themeColors[idx]) {
      return themeColors[idx];
    }
  }
  return undefined;
}

function parseThemeColors(themeXml?: string): string[] {
  const fallback = [
    "#FFFFFF", // 0 lt1
    "#000000", // 1 dk1
    "#EEECE1", // 2 lt2
    "#1F497D", // 3 dk2
    "#4F81BD", // 4 accent1
    "#C0504D", // 5 accent2
    "#9BBB59", // 6 accent3
    "#8064A2", // 7 accent4
    "#4BACC6", // 8 accent5
    "#F79646", // 9 accent6
  ];
  if (!themeXml || typeof DOMParser === "undefined") return fallback;
  try {
    const doc = new DOMParser().parseFromString(themeXml, "application/xml");
    const scheme = doc.getElementsByTagName("a:clrScheme")[0];
    if (!scheme) return fallback;
    const keys = [
      "a:lt1",
      "a:dk1",
      "a:lt2",
      "a:dk2",
      "a:accent1",
      "a:accent2",
      "a:accent3",
      "a:accent4",
      "a:accent5",
      "a:accent6",
    ];
    return keys.map((tag, i) => {
      const node = scheme.getElementsByTagName(tag)[0];
      if (!node) return fallback[i];
      const srgb = node.getElementsByTagName("a:srgbClr")[0];
      if (srgb?.getAttribute("val")) return `#${srgb.getAttribute("val")}`;
      const sys = node.getElementsByTagName("a:sysClr")[0];
      if (sys?.getAttribute("lastClr")) return `#${sys.getAttribute("lastClr")}`;
      return fallback[i];
    });
  } catch {
    return fallback;
  }
}

function parseStylesXml(stylesXml: string, themeColors: string[]) {
  const fonts: ParsedXlsxFont[] = [];
  const fills: Array<string | undefined> = [];
  const borders: ParsedXlsxBorder[] = [];
  const xfs: ParsedXlsxXf[] = [];
  if (!stylesXml || typeof DOMParser === "undefined") {
    return { fonts, fills, borders, xfs };
  }

  const doc = new DOMParser().parseFromString(stylesXml, "application/xml");

  const fontNodes = Array.from(doc.querySelectorAll("fonts > font"));
  for (const fn of fontNodes) {
    const sz = fn.querySelector("sz")?.getAttribute("val");
    fonts.push({
      bold: Boolean(fn.querySelector("b")),
      italic: Boolean(fn.querySelector("i")),
      color: parseColorElement(fn.querySelector("color"), themeColors),
      sizePt: sz ? Number(sz) : undefined,
    });
  }

  const fillNodes = Array.from(doc.querySelectorAll("fills > fill"));
  for (const fl of fillNodes) {
    const pattern = fl.querySelector("patternFill");
    const pType = pattern?.getAttribute("patternType") || "";
    if (!pattern || pType === "none" || pType === "gray125") {
      fills.push(undefined);
      continue;
    }
    const fg = parseColorElement(pattern.querySelector("fgColor"), themeColors);
    fills.push(fg);
  }

  const borderNodes = Array.from(doc.querySelectorAll("borders > border"));
  const readSide = (el: Element | null): ParsedXlsxBorderSide | undefined => {
    if (!el) return undefined;
    const style = el.getAttribute("style") || "";
    if (!style || style === "none") return undefined;
    const color = parseColorElement(el.querySelector("color"), themeColors) || "#4B5563";
    return { style, color };
  };
  for (const bn of borderNodes) {
    borders.push({
      top: readSide(bn.querySelector("top")),
      right: readSide(bn.querySelector("right")),
      bottom: readSide(bn.querySelector("bottom")),
      left: readSide(bn.querySelector("left")),
    });
  }

  const xfNodes = Array.from(doc.querySelectorAll("cellXfs > xf"));
  for (const xf of xfNodes) {
    const alignment = xf.querySelector("alignment");
    const horiz = alignment?.getAttribute("horizontal");
    const hAlign =
      horiz === "center" || horiz === "centerContinuous"
        ? "center"
        : horiz === "right"
          ? "right"
          : horiz === "left"
            ? "left"
            : undefined;
    xfs.push({
      fontId: Number(xf.getAttribute("fontId") || 0),
      fillId: Number(xf.getAttribute("fillId") || 0),
      borderId: Number(xf.getAttribute("borderId") || 0),
      hAlign,
      wrapText:
        alignment?.getAttribute("wrapText") === "1" ||
        alignment?.getAttribute("wrapText") === "true",
    });
  }

  return { fonts, fills, borders, xfs };
}

function colLettersToIndex(letters: string): number {
  let num = 0;
  for (let i = 0; i < letters.length; i++) {
    num = num * 26 + (letters.charCodeAt(i) - 64);
  }
  return num - 1;
}

function parseCellRef(ref: string): { r: number; c: number } | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.trim());
  if (!m) return null;
  return { c: colLettersToIndex(m[1].toUpperCase()), r: Number(m[2]) - 1 };
}

/**
 * Extracts rich visual spreadsheet metadata (column widths, row heights,
 * merged cells, borders, fill colors, fonts, alignment, wrapText, RTL flag)
 * directly from the .xlsx ZIP archive so Excel -> PDF keeps layout offline.
 */
export async function parseXlsxVisualTables(raw: Uint8Array): Promise<StyledTableData[]> {
  const XLSX = await import("xlsx");
  const JSZip = (await import("jszip")).default;
  const wb = XLSX.read(raw, { type: "array", cellStyles: true, cellNF: true });
  const zip = await JSZip.loadAsync(raw);

  const themeEntry = zip.file("xl/theme/theme1.xml");
  const themeColors = parseThemeColors(themeEntry ? await themeEntry.async("text") : undefined);

  const stylesEntry = zip.file("xl/styles.xml");
  const styles = parseStylesXml(
    stylesEntry ? await stylesEntry.async("text") : "",
    themeColors
  );

  // Map sheet names -> worksheet xml paths via workbook.xml + rels
  const sheetXmlPaths: string[] = [];
  try {
    const wbXml = await zip.file("xl/workbook.xml")?.async("text");
    const relsXml = await zip.file("xl/_rels/workbook.xml.rels")?.async("text");
    if (wbXml && relsXml && typeof DOMParser !== "undefined") {
      const relMap = new Map<string, string>();
      const relDoc = new DOMParser().parseFromString(relsXml, "application/xml");
      for (const rel of Array.from(relDoc.getElementsByTagName("Relationship"))) {
        const id = rel.getAttribute("Id") || "";
        const target = (rel.getAttribute("Target") || "").replace(/^\/+/, "");
        if (id && target) {
          relMap.set(id, target.startsWith("xl/") ? target : `xl/${target}`);
        }
      }
      const wbDoc = new DOMParser().parseFromString(wbXml, "application/xml");
      for (const sh of Array.from(wbDoc.getElementsByTagName("sheet"))) {
        const rid = sh.getAttribute("r:id") || "";
        const p = relMap.get(rid);
        sheetXmlPaths.push(p || "");
      }
    }
  } catch {
    // Fallback to sheet1..sheetN below
  }

  const tables: StyledTableData[] = [];

  for (let i = 0; i < wb.SheetNames.length; i++) {
    const name = wb.SheetNames[i];
    const ws = wb.Sheets[name];
    const rowsRaw = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: "",
      raw: false,
    });
    const maxRows = Math.min(rowsRaw.length, 450);
    const trimmedRows = rowsRaw
      .slice(0, maxRows)
      .map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "")) : []));

    const refRange = ws["!ref"] ? XLSX.utils.decode_range(ws["!ref"]) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
    const colCountFromRows = Math.max(1, ...trimmedRows.map((r) => r.length));
    const colCount = Math.min(24, Math.max(colCountFromRows, refRange.e.c - refRange.s.c + 1));
    const rowCount = Math.max(1, trimmedRows.length);

    // Defaults
    const colWidthsPt: number[] = Array.from({ length: colCount }, () => 74);
    const rowHeightsPt: number[] = Array.from({ length: rowCount }, () => 20);
    const merges: StyledTableMerge[] = [];
    const cellStyleMap: Record<string, StyledTableCell> = {};
    let isSheetRtl = false;

    // SheetJS parsed column widths & merges
    if (Array.isArray(ws["!cols"])) {
      ws["!cols"].forEach((col, cIdx) => {
        if (cIdx >= colCount || !col) return;
        const cAny = col as { wpt?: number; wpx?: number; wch?: number };
        if (typeof cAny.wpt === "number" && cAny.wpt > 10) colWidthsPt[cIdx] = cAny.wpt;
        else if (typeof cAny.wpx === "number" && cAny.wpx > 12) colWidthsPt[cIdx] = cAny.wpx * 0.75;
        else if (typeof cAny.wch === "number" && cAny.wch > 1) colWidthsPt[cIdx] = Math.max(26, cAny.wch * 5.8 + 8);
      });
    }
    if (Array.isArray(ws["!rows"])) {
      ws["!rows"].forEach((row, rIdx) => {
        if (rIdx >= rowCount || !row) return;
        if (typeof row.hpt === "number" && row.hpt > 8) rowHeightsPt[rIdx] = row.hpt;
        else if (typeof row.hpx === "number" && row.hpx > 10) rowHeightsPt[rIdx] = row.hpx * 0.75;
      });
    }
    if (Array.isArray(ws["!merges"])) {
      for (const m of ws["!merges"]) {
        if (m.s.r < rowCount && m.s.c < colCount) {
          merges.push({
            s: { r: m.s.r, c: m.s.c },
            e: { r: Math.min(rowCount - 1, m.e.r), c: Math.min(colCount - 1, m.e.c) },
          });
        }
      }
    }

    // Parse raw worksheet XML for exact borders, fills, fonts, alignment, wrapText, rightToLeft
    const sheetPath = sheetXmlPaths[i] || `xl/worksheets/sheet${i + 1}.xml`;
    const sheetEntry = zip.file(sheetPath);
    if (sheetEntry && typeof DOMParser !== "undefined") {
      try {
        const xml = await sheetEntry.async("text");
        const doc = new DOMParser().parseFromString(xml, "application/xml");
        const sv = doc.querySelector("sheetView");
        if (sv?.getAttribute("rightToLeft") === "1" || sv?.getAttribute("rightToLeft") === "true") {
          isSheetRtl = true;
        }
        // Raw <col> widths if SheetJS missed them
        for (const colEl of Array.from(doc.querySelectorAll("cols > col"))) {
          const min = Number(colEl.getAttribute("min") || 1) - 1;
          const max = Number(colEl.getAttribute("max") || min + 1) - 1;
          const w = Number(colEl.getAttribute("width") || 0);
          if (w > 0) {
            for (let c = Math.max(0, min); c <= Math.min(colCount - 1, max); c++) {
              colWidthsPt[c] = Math.max(24, w * 5.6 + 8);
            }
          }
        }
        // Raw cell styles
        for (const cEl of Array.from(doc.querySelectorAll("sheetData > row > c"))) {
          const ref = cEl.getAttribute("r");
          const sAttr = cEl.getAttribute("s");
          if (!ref || sAttr === null) continue;
          const coord = parseCellRef(ref);
          if (!coord || coord.r >= rowCount || coord.c >= colCount) continue;
          const xf = styles.xfs[Number(sAttr)];
          if (!xf) continue;
          const font = styles.fonts[xf.fontId];
          const fill = styles.fills[xf.fillId];
          const border = styles.borders[xf.borderId];
          const cellMeta: StyledTableCell = {};
          if (font?.bold) cellMeta.bold = true;
          if (font?.italic) cellMeta.italic = true;
          if (font?.color) cellMeta.textColor = font.color;
          if (font?.sizePt) cellMeta.fontSizePt = Math.max(7, Math.min(18, font.sizePt));
          if (fill) cellMeta.fillColor = fill;
          if (xf.hAlign) cellMeta.hAlign = xf.hAlign;
          if (xf.wrapText) cellMeta.wrapText = true;
          if (border) {
            cellMeta.borders = {
              top: border.top ? { width: getBorderWidth(border.top.style), color: border.top.color } : undefined,
              right: border.right ? { width: getBorderWidth(border.right.style), color: border.right.color } : undefined,
              bottom: border.bottom ? { width: getBorderWidth(border.bottom.style), color: border.bottom.color } : undefined,
              left: border.left ? { width: getBorderWidth(border.left.style), color: border.left.color } : undefined,
            };
          }
          cellStyleMap[`${coord.r},${coord.c}`] = cellMeta;
        }
        // Raw merges if SheetJS missed them
        if (merges.length === 0) {
          for (const mc of Array.from(doc.querySelectorAll("mergeCells > mergeCell"))) {
            const mref = mc.getAttribute("ref") || "";
            const [a, b] = mref.split(":");
            const pa = a ? parseCellRef(a) : null;
            const pb = b ? parseCellRef(b) : null;
            if (pa && pb && pa.r < rowCount && pa.c < colCount) {
              merges.push({
                s: { r: pa.r, c: pa.c },
                e: { r: Math.min(rowCount - 1, pb.r), c: Math.min(colCount - 1, pb.c) },
              });
            }
          }
        }
      } catch {
        // Proceed with SheetJS geometry alone
      }
    }

    tables.push({
      title: name,
      rows: trimmedRows,
      colCount,
      colWidthsPt,
      rowHeightsPt,
      merges,
      cellStyles: cellStyleMap,
      isRtlSheet: isSheetRtl,
    });
  }

  return tables;
}
