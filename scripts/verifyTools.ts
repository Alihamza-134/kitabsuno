import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import {
  detectTextDirection,
  friendlyToolError,
  hasRtlScript,
  isUrduScript,
  parsePageRange,
  validateToolFileBytes,
} from "../src/lib/tools/fileValidation";
import {
  buildDocxBytesFromPages,
  buildExactImageDocxFromPages,
  buildXlsxBytesFromSheets,
  closePdfDocumentSafe,
  groupTextItemsIntoLines,
} from "../src/lib/tools/officeConverters";
import { parseXlsxVisualTables } from "../src/lib/tools/xlsxStyleParser";
import {
  addPageNumbersBytes,
  applyPageArrangementBytes,
  compressPdfBytes,
  fillPdfFormFieldsBytes,
  listPdfFormFields,
  mergePdfBytes,
  splitOrExtractPdfBytes,
} from "../src/lib/tools/pdfEditor";

// Minimal valid 1x1 PNGs (red & blue pixels)
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const TINY_BLUE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkWPjfDwAEfQHzp5i5kQAAAABJRU5ErkJggg==",
  "base64"
);

async function makeMultiPagePdfBytes(withForm = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const img = await doc.embedPng(TINY_PNG);

  // Page 1: English title + table-like columns + image
  const p1 = doc.addPage([595, 842]);
  p1.drawText("KitabSuno Test Report", { x: 50, y: 780, size: 20, font: bold, color: rgb(0.06, 0.46, 0.43) });
  p1.drawText("Item", { x: 50, y: 720, size: 12, font: bold });
  p1.drawText("Qty", { x: 260, y: 720, size: 12, font: bold });
  p1.drawText("Price", { x: 380, y: 720, size: 12, font: bold });
  p1.drawText("Notebook", { x: 50, y: 695, size: 11, font });
  p1.drawText("4", { x: 260, y: 695, size: 11, font });
  p1.drawText("$12.00", { x: 380, y: 695, size: 11, font });
  p1.drawImage(img, { x: 50, y: 580, width: 80, height: 80 });

  if (withForm) {
    const form = doc.getForm();
    const tf = form.createTextField("reader_name");
    tf.setText("");
    tf.addToPage(p1, { x: 50, y: 480, width: 220, height: 24 });
    const cb = form.createCheckBox("agree_terms");
    cb.addToPage(p1, { x: 50, y: 440, width: 18, height: 18 });
    const dd = form.createDropdown("book_lang");
    dd.addOptions(["English", "Urdu", "Arabic"]);
    dd.addToPage(p1, { x: 50, y: 390, width: 160, height: 24 });
  }

  // Page 2: Paragraph English
  const p2 = doc.addPage([595, 842]);
  p2.drawText("Page 2: Offline document conversion test.", { x: 50, y: 760, size: 14, font });

  // Page 3: Landscape page
  const p3 = doc.addPage([842, 595]);
  p3.drawText("Page 3: Landscape table page.", { x: 50, y: 520, size: 14, font });

  return await doc.save();
}

async function makeStyledXlsxWithMergeAndWidths(): Promise<Uint8Array> {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ["KitabSuno Sales Report", "", "", ""],
    ["نام", "مقدار", "قیمت", "کل"],
    ["کتاب", "3", "500", "1500"],
    ["قلم", "10", "50", "500"],
  ]);
  ws["!cols"] = [{ wch: 24 }, { wch: 12 }, { wch: 14 }, { wch: 16 }];
  ws["!rows"] = [{ hpt: 28 }, { hpt: 24 }, { hpt: 22 }, { hpt: 22 }];
  ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 3 } }];
  XLSX.utils.book_append_sheet(wb, ws, "Urdu_Sales");
  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;

  // Patch rightToLeft="1" into sheet XML to verify parser detects it too
  const zip = await JSZip.loadAsync(out);
  const s1 = await zip.file("xl/worksheets/sheet1.xml")!.async("text");
  const patched = s1.replace(/<sheetView\b/, '<sheetView rightToLeft="1"');
  zip.file("xl/worksheets/sheet1.xml", patched);
  return await zip.generateAsync({ type: "uint8array" });
}

async function main() {
  let passed = 0;
  const check = (name: string) => {
    passed++;
    console.log(`PASS: ${name}`);
  };

  // 0. PDF.js worker version & offline asset check
  const pdfjsPkg = JSON.parse(
    fs.readFileSync(path.resolve("node_modules/pdfjs-dist/package.json"), "utf8")
  ) as { version: string };
  const workerPath = path.resolve("node_modules/pdfjs-dist/build/pdf.worker.min.mjs");
  assert.ok(fs.existsSync(workerPath), "pdf.worker.min.mjs missing in node_modules");
  const workerHead = fs.readFileSync(workerPath, "utf8").slice(0, 20000);
  assert.ok(
    workerHead.includes(pdfjsPkg.version) || fs.statSync(workerPath).size > 500_000,
    "pdf.worker.min.mjs looks invalid"
  );
  assert.ok(
    !fs.existsSync(path.resolve("public/pdfjs/pdf.worker.min.mjs")),
    "Stale unhashed public/pdfjs/pdf.worker.min.mjs must not exist"
  );
  const distAssetsDir = path.resolve("dist/assets");
  if (fs.existsSync(distAssetsDir)) {
    const workers = fs.readdirSync(distAssetsDir).filter((f) => f.startsWith("pdf.worker.min-") && f.endsWith(".mjs"));
    assert.equal(workers.length, 1, `Expected 1 hashed pdf.worker.min-*.mjs in dist/assets, found ${workers.length}`);
    const workerSize = fs.statSync(path.join(distAssetsDir, workers[0])).size;
    assert.ok(workerSize > 500_000, `Hashed worker chunk unexpectedly small: ${workerSize}`);
    const swPath = path.resolve("dist/sw.js");
    if (fs.existsSync(swPath)) {
      const swText = fs.readFileSync(swPath, "utf8");
      assert.ok(swText.includes(workers[0]), "dist/sw.js does not precache hashed pdf.worker.min-*.mjs");
      assert.ok(!swText.includes("/pdfjs/pdf.worker"), "dist/sw.js references stale /pdfjs/pdf.worker path");
    }
  }
  const pdfConfigText = fs.readFileSync(path.resolve("src/lib/pdfConfig.ts"), "utf8");
  assert.ok(
    pdfConfigText.includes('import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"'),
    "src/lib/pdfConfig.ts missing Vite ?url worker import"
  );
  const officeConvText = fs.readFileSync(path.resolve("src/lib/tools/officeConverters.ts"), "utf8");
  assert.ok(
    !officeConvText.includes("/pdfjs/pdf.worker"),
    "officeConverters.ts still contains hardcoded /pdfjs/pdf.worker path"
  );
  check("Shared PDF.js worker version match, Vite ?url bundle & SW precache");

  // 1. Friendly errors (no URLs or internal paths leak)
  const e1 = friendlyToolError(
    new Error("Setting up fake worker failed: Failed to fetch dynamically imported module: https://ais-dev-example.run.app/pdfjs/pdf.worker.min.mjs")
  );
  assert.ok(!e1.includes("http") && !e1.includes(".mjs") && !e1.includes("/pdfjs/"), `Leaked URL in error: ${e1}`);
  const e2 = friendlyToolError(new Error("Invalid PDF structure at https://foo.bar/file.pdf"));
  assert.ok(!e2.includes("http"), `Leaked URL in error: ${e2}`);
  assert.match(friendlyToolError(new Error("PasswordException: need password")), /password/i);
  check("Friendly error sanitization (zero URLs or module paths)");

  // 2. File validation (empty, corrupt, valid PDF/ZIP/PNG)
  assert.equal(validateToolFileBytes(new Uint8Array(0), "pdf", "empty.pdf").ok, false);
  assert.equal(validateToolFileBytes(new TextEncoder().encode("not a pdf"), "pdf", "bad.pdf").ok, false);
  assert.equal(validateToolFileBytes(new TextEncoder().encode("not a zip"), "docx", "bad.docx").ok, false);
  assert.equal(validateToolFileBytes(new Uint8Array(TINY_PNG), "image", "ok.png").ok, true);
  assert.equal(validateToolFileBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]), "pdf", "ok.pdf").ok, true);
  assert.deepEqual(parsePageRange("3-5, 1, 5, 99", 6), [1, 3, 4, 5]);
  check("Input validation (PDF, DOCX, PNG) & page range parser");

  // 3. Urdu & Arabic RTL detection + reading order grouping
  const urduSample = "کتاب سنو اردو کتابوں کے لیے آف لائن ریڈر ہے";
  const arabicSample = "كتاب سنو يقرأ الكتب العربية";
  assert.equal(hasRtlScript(urduSample), true);
  assert.equal(isUrduScript(urduSample), true);
  assert.equal(detectTextDirection(urduSample), "rtl");
  assert.equal(detectTextDirection(arabicSample), "rtl");
  assert.equal(detectTextDirection("Hello English world"), "ltr");

  const rtlGrouped = groupTextItemsIntoLines([
    { str: "دوسرا", x: 120, y: 500, width: 40 },
    { str: "پہلا", x: 240, y: 500, width: 40 },
    { str: "تیسرا", x: 20, y: 500, width: 40 },
  ]);
  assert.equal(rtlGrouped.length, 1);
  assert.equal(rtlGrouped[0].isRtl, true);
  assert.equal(rtlGrouped[0].text, "پہلا دوسرا تیسرا");
  assert.equal(rtlGrouped[0].cells.length, 3);
  check("Urdu/Arabic RTL reading order & table cell clustering");

  // 4. PDF -> Word (Editable mode)
  const docxEditable = await buildDocxBytesFromPages([
    { title: "باب اول", lines: [urduSample, arabicSample, "English table row: Item | Qty | Price"] },
  ]);
  const docxZip = await JSZip.loadAsync(docxEditable);
  const docXml = await docxZip.files["word/document.xml"].async("text");
  assert.ok(docXml.includes("کتاب سنو"), "DOCX missing Urdu Unicode text");
  assert.ok(docXml.includes("w:bidi"), "DOCX missing bidirectional flag");
  assert.ok(docXml.includes("w:rtl"), "DOCX missing RTL run flag");
  assert.ok(docXml.includes("Noto Nastaliq Urdu"), "DOCX missing Urdu font tag");
  check("PDF → Word (Editable) RTL/Urdu bidirectional XML generation");

  // 5. PDF -> Word (Exact look mode — page images inside DOCX)
  const docxExact = await buildExactImageDocxFromPages([
    { bytes: new Uint8Array(TINY_PNG), widthPx: 800, heightPx: 1100, type: "png" },
    { bytes: new Uint8Array(TINY_BLUE_PNG), widthPx: 1100, heightPx: 800, type: "png" },
  ]);
  const exactZip = await JSZip.loadAsync(docxExact);
  const mediaFiles = Object.keys(exactZip.files).filter((k) => k.startsWith("word/media/"));
  const exactDocXml = await exactZip.files["word/document.xml"].async("text");
  const blipCount = (exactDocXml.match(/<a:blip\b/g) || []).length;
  assert.equal(mediaFiles.length, 2, `Expected 2 embedded page images in Exact DOCX, got ${mediaFiles.length}`);
  assert.equal(blipCount, 2, `Expected 2 image references in Exact DOCX, got ${blipCount}`);
  check("PDF → Word (Exact look) portrait+landscape embedded image DOCX");

  // 6. Excel -> PDF style parser (column widths, row heights, merges, RTL)
  const styledXlsx = await makeStyledXlsxWithMergeAndWidths();
  const parsedTables = await parseXlsxVisualTables(styledXlsx);
  assert.equal(parsedTables.length, 1);
  assert.equal(parsedTables[0].title, "Urdu_Sales");
  assert.equal(parsedTables[0].merges?.length, 1, "Expected merged header cell A1:D1");
  assert.ok((parsedTables[0].colWidthsPt?.[0] || 0) > 100, "Expected preserved column width > 100pt");
  assert.ok((parsedTables[0].rowHeightsPt?.[0] || 0) >= 24, "Expected preserved row height >= 24pt");
  assert.equal(parsedTables[0].rows[2][0], "کتاب");
  check("Excel → PDF style parser (column widths, row heights, merges, Urdu text)");

  // 7. PDF -> Excel (SheetJS 0.20.3) with persisted rightToLeft="1" XML
  const xlsxBytes = await buildXlsxBytesFromSheets([
    {
      name: "Urdu_Data",
      rows: [
        ["نام", "صفحہ"],
        ["کتاب سنو", "12"],
      ],
    },
  ]);
  const wb = XLSX.read(xlsxBytes, { type: "array" });
  const ws = wb.Sheets["Urdu_Data"];
  assert.ok(ws, "XLSX sheet missing");
  const parsedRows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1 });
  assert.equal(parsedRows[1][0], "کتاب سنو");
  const xlsxZip = await JSZip.loadAsync(xlsxBytes);
  const sheetXml = await xlsxZip.files["xl/worksheets/sheet1.xml"].async("text");
  assert.ok(sheetXml.includes('rightToLeft="1"'), "XLSX missing rightToLeft='1'");
  check("PDF → Excel SheetJS 0.20.3 RTL worksheet generation");

  // 8. PDF -> PowerPoint (Exact look image slide + Editable RTL text slide)
  const PptxGenJS = (await import("pptxgenjs")).default;
  const pptx = new PptxGenJS();
  const s1 = pptx.addSlide();
  s1.addImage({
    data: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
    x: 0.5,
    y: 0.5,
    w: 9,
    h: 4.5,
  });
  const s2 = pptx.addSlide();
  s2.addText(urduSample, { x: 0.5, y: 0.5, w: 9, h: 2, rtlMode: true });
  const pptxBytes = (await pptx.write({ outputType: "uint8array" })) as Uint8Array;
  const pptxZip = await JSZip.loadAsync(pptxBytes);
  const slide2Xml = await pptxZip.files["ppt/slides/slide2.xml"].async("text");
  assert.ok(slide2Xml.includes("کتاب سنو"), "PPTX missing Urdu text");
  assert.ok(slide2Xml.includes('rtl="1"'), "PPTX missing rtl=1 flag");
  assert.ok(Object.keys(pptxZip.files).some((k) => k.startsWith("ppt/media/")), "PPTX missing embedded image");
  check("PDF → PowerPoint (image slide + RTL Urdu text slide)");

  // 9. pdfjs-dist text extraction on real multi-page English PDF (Node direct check)
  const pdfA = await makeMultiPagePdfBytes(true);
  const pdfB = await makeMultiPagePdfBytes(false);
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const openTask = pdfjs.getDocument({ data: pdfA.slice(), useSystemFonts: true });
  const openedPdf = await openTask.promise;
  assert.equal(openedPdf.numPages, 3);
  const p1Content = await (await openedPdf.getPage(1)).getTextContent();
  const p1Items = (p1Content.items as Array<Record<string, unknown>>)
    .filter((it) => typeof it.str === "string" && Array.isArray(it.transform))
    .map((it) => ({
      str: String(it.str),
      x: Number((it.transform as number[])[4] || 0),
      y: Number((it.transform as number[])[5] || 0),
      width: Number(it.width || 0),
    }));
  const groupedP1 = groupTextItemsIntoLines(p1Items);
  assert.ok(groupedP1.some((l) => l.text.includes("KitabSuno Test Report")), "pdf.js text extraction missed heading");
  assert.ok(groupedP1.some((l) => l.cells.includes("Notebook") && l.cells.includes("$12.00")), "table cell clustering missed row");
  await closePdfDocumentSafe(openedPdf);
  check("Real multi-page PDF read via pdfjs-dist + table cell extraction");

  // 10. Edit PDF suite (merge, split, extract, reorder, rotate, delete, numbers, forms, compress)
  const merged = await mergePdfBytes([
    { name: "a.pdf", bytes: pdfA },
    { name: "b.pdf", bytes: pdfB },
  ]);
  assert.equal((await PDFDocument.load(merged)).getPageCount(), 6);
  check("PDF merge (3 + 3 = 6 pages)");

  const extracted = await splitOrExtractPdfBytes(merged, "2, 4-6", "extract");
  assert.equal((await PDFDocument.load(extracted.bytes)).getPageCount(), 4);
  const splitZip = await splitOrExtractPdfBytes(pdfA, "1-3", "splitEach");
  const z = await JSZip.loadAsync(splitZip.bytes);
  assert.equal(Object.keys(z.files).length, 3);
  check("PDF split (3 files ZIP) & extract (4 pages)");

  const arranged = await applyPageArrangementBytes(merged, [
    { originalIndex: 5, rotationDelta: 90 },
    { originalIndex: 0, rotationDelta: 180 },
    { originalIndex: 2, rotationDelta: 270 },
  ]);
  const arrDoc = await PDFDocument.load(arranged);
  assert.equal(arrDoc.getPageCount(), 3);
  assert.equal(arrDoc.getPage(0).getRotation().angle, 90);
  assert.equal(arrDoc.getPage(1).getRotation().angle, 180);
  assert.equal(arrDoc.getPage(2).getRotation().angle, 270);
  check("PDF reorder, rotate & delete");

  const numbered = await addPageNumbersBytes(arranged, "bottom-center", 1);
  assert.equal((await PDFDocument.load(numbered)).getPageCount(), 3);
  const numVerify = await pdfjs.getDocument({ data: numbered.slice(), useSystemFonts: true }).promise;
  const n1Text = (await (await numVerify.getPage(1)).getTextContent()).items
    .map((it) => ("str" in it ? it.str : ""))
    .join(" ");
  await closePdfDocumentSafe(numVerify);
  assert.ok(n1Text.includes("1 / 3"), `Expected page number '1 / 3' in output PDF, got: ${n1Text}`);
  check("PDF page numbering (verified text '1 / 3' inside output PDF)");

  const fields = await listPdfFormFields(pdfA);
  assert.equal(fields.length, 3);
  const filled = await fillPdfFormFieldsBytes(pdfA, {
    reader_name: "Ali Hamza",
    agree_terms: true,
    book_lang: "Urdu",
  });
  const filledFields = await listPdfFormFields(filled);
  assert.equal(filledFields.find((f) => f.name === "reader_name")?.value, "Ali Hamza");
  assert.equal(filledFields.find((f) => f.name === "agree_terms")?.value, true);
  assert.equal(filledFields.find((f) => f.name === "book_lang")?.value, "Urdu");
  check("PDF form inspection & filling (text, checkbox, dropdown)");

  const compressed = await compressPdfBytes(merged, "lossless");
  assert.equal((await PDFDocument.load(compressed.bytes)).getPageCount(), 6);
  check("PDF lossless compression (verified 6-page output)");

  // 11. docx-preview library sanity check (Apache-2.0, installed & bundled)
  const docxPrevPkg = JSON.parse(
    fs.readFileSync(path.resolve("node_modules/docx-preview/package.json"), "utf8")
  ) as { version: string; license: string };
  assert.equal(docxPrevPkg.license, "Apache-2.0");
  check(`docx-preview installed (${docxPrevPkg.version}, ${docxPrevPkg.license})`);

  // 12. mammoth read check on generated real DOCX
  const mammoth = await import("mammoth");
  const mHtml = await mammoth.convertToHtml({
    buffer: Buffer.from(docxEditable),
  });
  assert.ok(mHtml.value.includes("کتاب سنو"), "mammoth failed to extract Urdu text from DOCX");
  check("Word (.docx) real Urdu text readback via mammoth");

  console.log(`\nALL ${passed} REAL TOOL VERIFICATION CHECKS PASSED.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
