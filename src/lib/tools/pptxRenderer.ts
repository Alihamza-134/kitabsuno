import { PDFDocument } from "pdf-lib";
import {
  assertNotAborted,
  detectTextDirection,
  isUrduScript,
} from "./fileValidation";
import {
  bytesToDataUrl,
  dataUrlToBytes,
  ensureBundledFontsLoaded,
  pickFontFamilyForText,
} from "./rtlCanvasPdf";

type ProgressFn = (pct: number, label: string) => void;

const EMU_PER_PT = 12700;

function resolveThemeColor(name: string | null, themeMap: Record<string, string>): string | undefined {
  if (!name) return undefined;
  if (themeMap[name]) return themeMap[name];
  if (name === "tx1") return themeMap["dk1"] || "#111827";
  if (name === "bg1") return themeMap["lt1"] || "#FFFFFF";
  if (name === "tx2") return themeMap["dk2"] || "#374151";
  if (name === "bg2") return themeMap["lt2"] || "#F3F4F6";
  return undefined;
}

function readColorFromNode(node: Element | null, themeMap: Record<string, string>): string | undefined {
  if (!node) return undefined;
  const srgb = node.getElementsByTagName("a:srgbClr")[0];
  if (srgb?.getAttribute("val")) return `#${srgb.getAttribute("val")}`;
  const scheme = node.getElementsByTagName("a:schemeClr")[0];
  if (scheme?.getAttribute("val")) return resolveThemeColor(scheme.getAttribute("val"), themeMap);
  return undefined;
}

function parsePptxTheme(xml?: string): Record<string, string> {
  const map: Record<string, string> = {
    dk1: "#111827",
    lt1: "#FFFFFF",
    dk2: "#1F2937",
    lt2: "#F8FAFC",
    accent1: "#0F766E",
    accent2: "#F5B942",
    accent3: "#3B82F6",
    accent4: "#10B981",
    accent5: "#6366F1",
    accent6: "#EC4899",
  };
  if (!xml || typeof DOMParser === "undefined") return map;
  try {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    const scheme = doc.getElementsByTagName("a:clrScheme")[0];
    if (!scheme) return map;
    for (const key of Object.keys(map)) {
      const el = scheme.getElementsByTagName(`a:${key}`)[0];
      if (!el) continue;
      const srgb = el.getElementsByTagName("a:srgbClr")[0];
      if (srgb?.getAttribute("val")) {
        map[key] = `#${srgb.getAttribute("val")}`;
        continue;
      }
      const sys = el.getElementsByTagName("a:sysClr")[0];
      if (sys?.getAttribute("lastClr")) {
        map[key] = `#${sys.getAttribute("lastClr")}`;
      }
    }
  } catch {
    // Keep defaults
  }
  return map;
}

function resolveZipTarget(baseFile: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = baseFile.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return parts.join("/");
}

function mimeFromExt(path: string): string {
  const low = path.toLowerCase();
  if (low.endsWith(".png")) return "image/png";
  if (low.endsWith(".webp")) return "image/webp";
  if (low.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

async function loadImage(dataUrl: string): Promise<HTMLImageElement | null> {
  return await new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function readXfrm(parent: Element | null): { x: number; y: number; w: number; h: number } | null {
  if (!parent) return null;
  const xfrm = parent.getElementsByTagName("a:xfrm")[0];
  if (!xfrm) return null;
  const off = xfrm.getElementsByTagName("a:off")[0];
  const ext = xfrm.getElementsByTagName("a:ext")[0];
  if (!off || !ext) return null;
  return {
    x: Number(off.getAttribute("x") || 0) / EMU_PER_PT,
    y: Number(off.getAttribute("y") || 0) / EMU_PER_PT,
    w: Number(ext.getAttribute("cx") || 0) / EMU_PER_PT,
    h: Number(ext.getAttribute("cy") || 0) / EMU_PER_PT,
  };
}

function wrapRunsText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const cand = line ? `${line} ${w}` : w;
    if (ctx.measureText(cand).width <= maxW) {
      line = cand;
    } else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Renders PPTX slides directly onto exact-aspect canvases keeping slide sizes,
 * backgrounds, positioned shapes, colors, borders, images, and RTL/Urdu text.
 * Complex SmartArt/charts/animations are approximate (labeled Beta in UI).
 */
export async function renderPptxFileToPdfBytes(
  raw: Uint8Array,
  options: { signal?: AbortSignal; onProgress?: ProgressFn } = {}
): Promise<{ bytes: Uint8Array; slideCount: number }> {
  await ensureBundledFontsLoaded();
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(raw);
  const parser = new DOMParser();

  // Read slide dimensions from presentation.xml (default 16:9 -> 960 x 540 pt)
  let slideW = 960;
  let slideH = 540;
  const presXml = await zip.file("ppt/presentation.xml")?.async("text");
  if (presXml) {
    const presDoc = parser.parseFromString(presXml, "application/xml");
    const sz = presDoc.getElementsByTagName("p:sldSz")[0];
    if (sz) {
      const cx = Number(sz.getAttribute("cx") || 0);
      const cy = Number(sz.getAttribute("cy") || 0);
      if (cx > 0 && cy > 0) {
        slideW = cx / EMU_PER_PT;
        slideH = cy / EMU_PER_PT;
      }
    }
  }

  const themeXml = await zip.file("ppt/theme/theme1.xml")?.async("text");
  const themeMap = parsePptxTheme(themeXml);

  const slidePaths = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
      return na - nb;
    });

  if (slidePaths.length === 0) {
    throw new Error("No slides found in this PowerPoint file.");
  }

  const scale = 1.6;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(100, Math.round(slideW * scale));
  canvas.height = Math.max(100, Math.round(slideH * scale));
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas unavailable.");

  const pdfDoc = await PDFDocument.create();

  for (let sIdx = 0; sIdx < slidePaths.length; sIdx++) {
    assertNotAborted(options.signal);
    const slidePath = slidePaths[sIdx];
    const slideXml = await zip.file(slidePath)!.async("text");
    const doc = parser.parseFromString(slideXml, "application/xml");

    // Parse slide relationships for embedded images
    const relsMap: Record<string, string> = {};
    const relsPath = slidePath.replace("ppt/slides/", "ppt/slides/_rels/") + ".rels";
    const relsXml = await zip.file(relsPath)?.async("text");
    if (relsXml) {
      const relDoc = parser.parseFromString(relsXml, "application/xml");
      for (const rel of Array.from(relDoc.getElementsByTagName("Relationship"))) {
        const id = rel.getAttribute("Id") || "";
        const target = rel.getAttribute("Target") || "";
        if (id && target) relsMap[id] = resolveZipTarget(slidePath, target);
      }
    }

    // 1. Background
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const bgPr = doc.getElementsByTagName("p:bgPr")[0];
    if (bgPr) {
      const gradFill = bgPr.getElementsByTagName("a:gradFill")[0];
      const solidFill = bgPr.getElementsByTagName("a:solidFill")[0];
      const blipFill = bgPr.getElementsByTagName("a:blipFill")[0];
      if (solidFill) {
        const c = readColorFromNode(solidFill, themeMap);
        if (c) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      } else if (gradFill) {
        const stops = Array.from(gradFill.getElementsByTagName("a:gs"));
        if (stops.length >= 2) {
          const g = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
          for (const st of stops) {
            const pos = Math.max(0, Math.min(1, Number(st.getAttribute("pos") || 0) / 100000));
            const col = readColorFromNode(st, themeMap) || "#FFFFFF";
            g.addColorStop(pos, col);
          }
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
      } else if (blipFill) {
        const rid = blipFill.getElementsByTagName("a:blip")[0]?.getAttribute("r:embed");
        const imgPath = rid ? relsMap[rid] : "";
        const imgFile = imgPath ? zip.file(imgPath) : null;
        if (imgFile) {
          const imgBytes = await imgFile.async("uint8array");
          const img = await loadImage(bytesToDataUrl(imgBytes, mimeFromExt(imgPath)));
          if (img) ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        }
      }
    }

    // 2. Render shapes & pictures in DOM order inside spTree
    const spTree = doc.getElementsByTagName("p:spTree")[0];
    const children = spTree ? Array.from(spTree.children) : [];

    for (const child of children) {
      const tag = child.tagName;
      if (tag === "p:pic") {
        const spPr = child.getElementsByTagName("p:spPr")[0];
        const box = readXfrm(spPr);
        const rid = child.getElementsByTagName("a:blip")[0]?.getAttribute("r:embed");
        const imgPath = rid ? relsMap[rid] : "";
        const imgFile = imgPath ? zip.file(imgPath) : null;
        if (box && imgFile) {
          try {
            const imgBytes = await imgFile.async("uint8array");
            const img = await loadImage(bytesToDataUrl(imgBytes, mimeFromExt(imgPath)));
            if (img) {
              ctx.drawImage(
                img,
                box.x * scale,
                box.y * scale,
                Math.max(1, box.w * scale),
                Math.max(1, box.h * scale)
              );
            }
          } catch {
            // Skip unreadable image
          }
        }
        continue;
      }

      if (tag === "p:sp") {
        const spPr = child.getElementsByTagName("p:spPr")[0];
        const box = readXfrm(spPr);
        if (!box || box.w <= 0 || box.h <= 0) continue;

        const rx = box.x * scale;
        const ry = box.y * scale;
        const rw = box.w * scale;
        const rh = box.h * scale;

        // Shape fill
        const solidFill = spPr?.getElementsByTagName("a:solidFill")[0] || null;
        const noFill = Boolean(spPr?.getElementsByTagName("a:noFill")[0]);
        const fillCol = !noFill ? readColorFromNode(solidFill, themeMap) : undefined;
        if (fillCol) {
          ctx.fillStyle = fillCol;
          ctx.fillRect(rx, ry, rw, rh);
        }

        // Shape outline
        const ln = spPr?.getElementsByTagName("a:ln")[0];
        if (ln && !ln.getElementsByTagName("a:noFill")[0]) {
          const lineCol = readColorFromNode(ln.getElementsByTagName("a:solidFill")[0] || null, themeMap);
          if (lineCol) {
            const lw = Math.max(1, (Number(ln.getAttribute("w") || 12700) / EMU_PER_PT) * scale);
            ctx.strokeStyle = lineCol;
            ctx.lineWidth = lw;
            ctx.strokeRect(rx, ry, rw, rh);
          }
        }

        // Text body
        const txBody = child.getElementsByTagName("p:txBody")[0];
        if (!txBody) continue;
        const pad = 8 * scale;
        const paragraphs = Array.from(txBody.getElementsByTagName("a:p"));
        let cursorY = ry + pad;

        for (const p of paragraphs) {
          const runs = Array.from(p.getElementsByTagName("a:r"));
          const plainText = runs.length > 0
            ? runs.map((r) => r.getElementsByTagName("a:t")[0]?.textContent || "").join("")
            : Array.from(p.getElementsByTagName("a:t")).map((t) => t.textContent || "").join("");
          const trimmed = plainText.trim();
          if (!trimmed) {
            cursorY += 10 * scale;
            continue;
          }

          const firstRPr = runs[0]?.getElementsByTagName("a:rPr")[0] || null;
          const pPr = p.getElementsByTagName("a:pPr")[0] || null;
          const szHundredths = Number(firstRPr?.getAttribute("sz") || 1800);
          const fontSizePx = Math.max(9, Math.min(72, szHundredths / 100)) * scale;
          const isBold = firstRPr?.getAttribute("b") === "1";
          const textCol =
            readColorFromNode(firstRPr?.getElementsByTagName("a:solidFill")[0] || null, themeMap) ||
            (fillCol ? "#FFFFFF" : "#111827");

          const pRtl =
            pPr?.getAttribute("rtl") === "1" || detectTextDirection(trimmed) === "rtl";
          const algn = pPr?.getAttribute("algn");
          const align: CanvasTextAlign =
            algn === "ctr" ? "center" : algn === "r" ? "right" : algn === "l" ? "left" : pRtl ? "right" : "left";

          const family = pickFontFamilyForText(trimmed);
          ctx.font = `${isBold ? "700" : "400"} ${fontSizePx}px ${family}`;
          ctx.fillStyle = textCol;
          ctx.direction = pRtl ? "rtl" : "ltr";
          ctx.textAlign = align;
          ctx.textBaseline = "top";

          const lineH = fontSizePx * (isUrduScript(trimmed) ? 2.1 : pRtl ? 1.55 : 1.32);
          const lines = wrapRunsText(ctx, trimmed, Math.max(20, rw - pad * 2));
          const anchorX =
            align === "center" ? rx + rw / 2 : align === "right" ? rx + rw - pad : rx + pad;

          ctx.save();
          ctx.beginPath();
          ctx.rect(rx, ry, rw, rh);
          ctx.clip();
          for (const line of lines) {
            ctx.fillText(line, anchorX, cursorY);
            cursorY += lineH;
          }
          ctx.restore();
        }
      }
    }

    const jpgBytes = dataUrlToBytes(canvas.toDataURL("image/jpeg", 0.9));
    const embedded = await pdfDoc.embedJpg(jpgBytes);
    const page = pdfDoc.addPage([slideW, slideH]);
    page.drawImage(embedded, { x: 0, y: 0, width: slideW, height: slideH });

    options.onProgress?.(
      Math.round(((sIdx + 1) / slidePaths.length) * 92),
      `Rendering slide ${sIdx + 1} of ${slidePaths.length}`
    );
  }

  canvas.width = 0;
  canvas.height = 0;
  const bytes = await pdfDoc.save({ useObjectStreams: true });
  return { bytes, slideCount: slidePaths.length };
}
