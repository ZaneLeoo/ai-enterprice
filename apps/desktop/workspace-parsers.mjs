import { inflateRawSync } from "node:zlib";

const MAX_ZIP_ENTRIES = 512;
const MAX_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_DIFF_CHARS = 10_000;
const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_VISION_DATA_URL_CHARS = 2_400_000;

const XML_ENTITIES = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

function decodeXml(value) {
  return value.replace(/&(?:amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-fA-F]+));/g, (match, dec, hex) => {
    if (dec) return String.fromCodePoint(Number.parseInt(dec, 10));
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
    return XML_ENTITIES[match] ?? match;
  });
}

/**
 * Parse a standard ZIP archive via its Central Directory (handles streaming data descriptors
 * produced by Word / Excel / LibreOffice without external dependencies).
 */
export function readZipEntries(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error("文件格式无效或已损坏。");
  }
  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocdOffset = offset;
      break;
    }
  }
  if (eocdOffset < 0) throw new Error("无法识别 ZIP/Office 文档结构。");
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const centralSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (entryCount > MAX_ZIP_ENTRIES || centralOffset + centralSize > buffer.length) {
    throw new Error("文档内部条目超出解析限制。");
  }
  const entries = new Map();
  let cursor = centralOffset;
  for (let i = 0; i < entryCount && cursor + 46 <= centralOffset + centralSize; i += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/") || uncompressedSize > MAX_ENTRY_BYTES) continue;
    entries.set(name, { method, compressedSize, uncompressedSize, localOffset });
  }
  return {
    names: () => [...entries.keys()],
    readText(name) {
      const meta = entries.get(name);
      if (!meta) return null;
      const offset = meta.localOffset;
      if (offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== 0x04034b50) return null;
      const localNameLen = buffer.readUInt16LE(offset + 26);
      const localExtraLen = buffer.readUInt16LE(offset + 28);
      const dataStart = offset + 30 + localNameLen + localExtraLen;
      const slice = buffer.subarray(dataStart, dataStart + meta.compressedSize);
      const raw =
        meta.method === 0
          ? slice
          : meta.method === 8
            ? inflateRawSync(slice, { maxOutputLength: MAX_ENTRY_BYTES })
            : null;
      if (!raw) return null;
      return raw.toString("utf8");
    },
  };
}

function paragraphText(xml) {
  const tokens = xml.replace(/<w:tab\b[^>]*\/>/g, "\t").replace(/<w:br\b[^>]*\/>/g, "\n");
  const pieces = [];
  for (const match of tokens.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)) {
    pieces.push(decodeXml(match[1]));
  }
  return pieces.join("").trim();
}

export function extractDocxLines(buffer) {
  const zip = readZipEntries(buffer);
  const xml = zip.readText("word/document.xml");
  if (!xml) throw new Error("DOCX 缺少正文内容。");
  const bodyMatch = xml.match(/<w:body\b[^>]*>([\s\S]*?)<\/w:body>/);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const lines = [];
  // Match top-level paragraphs and tables in document order.
  const blockRe = /<w:tbl\b[^>]*>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*>[\s\S]*?<\/w:p>/g;
  for (const block of body.matchAll(blockRe)) {
    const chunk = block[0];
    if (chunk.startsWith("<w:tbl")) {
      const rows = [];
      for (const rowMatch of chunk.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
        const cells = [];
        for (const cellMatch of rowMatch[1].matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)) {
          const paras = [];
          for (const pMatch of cellMatch[1].matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
            const text = paragraphText(pMatch[0]);
            if (text) paras.push(text);
          }
          cells.push(paras.join(" ").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim());
        }
        if (cells.length) rows.push(cells);
      }
      if (rows.length) {
        const width = Math.max(...rows.map((r) => r.length));
        const pad = (row) => Array.from({ length: width }, (_, i) => row[i] ?? "");
        lines.push(`| ${pad(rows[0]).join(" | ")} |`);
        lines.push(`| ${Array.from({ length: width }, () => "---").join(" | ")} |`);
        for (const row of rows.slice(1)) lines.push(`| ${pad(row).join(" | ")} |`);
      }
      continue;
    }
    const text = paragraphText(chunk);
    if (!text) continue;
    const styleMatch = chunk.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/);
    const style = styleMatch ? styleMatch[1] : "";
    const headingLevel = /^(?:Heading|标题)(\d)$/i.exec(style);
    if (headingLevel) {
      const level = Math.min(6, Math.max(1, Number.parseInt(headingLevel[1], 10)));
      lines.push(`${"#".repeat(level)} ${text}`);
    } else {
      lines.push(text);
    }
  }
  return lines;
}

function drawingParagraphText(xml) {
  const pieces = [];
  for (const match of xml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)) {
    pieces.push(decodeXml(match[1]));
  }
  return pieces.join("").replace(/\s+/g, " ").trim();
}

function extractDrawingBlocks(xml) {
  const lines = [];
  // Extract DrawingML tables and paragraphs in slide order.
  const withoutTables = xml.replace(/<a:tbl\b[^>]*>[\s\S]*?<\/a:tbl>/g, (tableChunk) => {
    const rows = [];
    for (const tr of tableChunk.matchAll(/<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g)) {
      const cells = [];
      for (const tc of tr[1].matchAll(/<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g)) {
        const paras = [];
        for (const p of tc[1].matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
          const text = drawingParagraphText(p[0]);
          if (text) paras.push(text);
        }
        cells.push(paras.join(" ").replace(/\|/g, "\\|").trim());
      }
      if (cells.length) rows.push(cells);
    }
    if (rows.length) {
      const width = Math.max(...rows.map((r) => r.length));
      const pad = (row) => Array.from({ length: width }, (_, i) => row[i] ?? "");
      lines.push(`| ${pad(rows[0]).join(" | ")} |`);
      lines.push(`| ${Array.from({ length: width }, () => "---").join(" | ")} |`);
      for (const row of rows.slice(1)) lines.push(`| ${pad(row).join(" | ")} |`);
    }
    return "";
  });

  for (const p of withoutTables.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
    const text = drawingParagraphText(p[0]);
    if (text) lines.push(text);
  }
  return lines;
}

/**
 * Pure-Node OOXML PPTX extractor: parses slide text, tables, and optional speaker notes.
 */
export function extractPptxSlides(buffer) {
  const zip = readZipEntries(buffer);
  const slideEntries = zip
    .names()
    .map((name) => {
      const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
      return match ? { name, index: Number.parseInt(match[1], 10) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.index - b.index);

  if (!slideEntries.length) {
    throw new Error("PPTX 缺少幻灯片内容。");
  }

  const slides = [];
  for (const entry of slideEntries) {
    const slideXml = zip.readText(entry.name) ?? "";
    const lines = extractDrawingBlocks(slideXml);
    const notesXml = zip.readText(`ppt/notesSlides/notesSlide${entry.index}.xml`);
    if (notesXml) {
      const noteLines = extractDrawingBlocks(notesXml).filter(
        (line) => line !== String(entry.index),
      );
      if (noteLines.length) {
        lines.push(`> 演讲备注：${noteLines.join(" ")}`);
      }
    }
    slides.push({
      slide: entry.index,
      lines,
      text: lines.join("\n"),
    });
  }
  return { totalSlides: slides.length, slides };
}

function colRefToIndex(ref) {
  let index = 0;
  for (const ch of ref) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) index = index * 26 + (code - 64);
    else break;
  }
  return Math.max(0, index - 1);
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const items = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const parts = [];
    for (const t of si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      parts.push(decodeXml(t[1]));
    }
    items.push(parts.join(""));
  }
  return items;
}

function parseSheetRows(sheetXml, sharedStrings, maxRows = 5000) {
  const rows = [];
  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= maxRows) break;
    const cells = [];
    let nextCol = 0;
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1];
      const inner = cellMatch[2] ?? "";
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      const col = refMatch ? colRefToIndex(refMatch[1]) : nextCol;
      nextCol = col + 1;
      if (col > 100) continue;
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch ? typeMatch[1] : "";
      let value;
      if (cellType === "inlineStr") {
        const parts = [];
        for (const t of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
          parts.push(decodeXml(t[1]));
        }
        value = parts.join("");
      } else {
        const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const raw = vMatch ? decodeXml(vMatch[1]) : "";
        if (cellType === "s") {
          const idx = Number.parseInt(raw, 10);
          value =
            Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : "";
        } else if (cellType === "b") {
          value = raw === "1" ? "TRUE" : "FALSE";
        } else {
          value = raw;
        }
      }
      while (cells.length < col) cells.push("");
      cells[col] = value.replace(/\r?\n/g, " ").trim();
    }
    if (cells.some((item) => item !== "")) rows.push(cells);
  }
  return rows;
}

export function extractXlsxWorkbook(buffer) {
  const zip = readZipEntries(buffer);
  const wbXml = zip.readText("xl/workbook.xml");
  if (!wbXml) throw new Error("XLSX 缺少工作簿结构。");
  const relsXml = zip.readText("xl/_rels/workbook.xml.rels") ?? "";
  const relMap = new Map();
  for (const rel of relsXml.matchAll(/<Relationship\b([^>]+)\/?>/g)) {
    const id = rel[1].match(/\bId="([^"]+)"/)?.[1];
    const target = rel[1].match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) {
      const normalized = target.startsWith("/")
        ? target.slice(1)
        : target.startsWith("xl/")
          ? target
          : `xl/${target.replace(/^\.\//, "")}`;
      relMap.set(id, normalized);
    }
  }
  const sharedStrings = parseSharedStrings(zip.readText("xl/sharedStrings.xml"));
  const sheets = [];
  let fallbackIndex = 1;
  for (const sheetTag of wbXml.matchAll(/<sheet\b([^>]+)\/?>/g)) {
    const attrs = sheetTag[1];
    const name = decodeXml(attrs.match(/\bname="([^"]+)"/)?.[1] ?? `Sheet${fallbackIndex}`);
    const relId = attrs.match(/\br:id="([^"]+)"/)?.[1];
    const path = (relId && relMap.get(relId)) || `xl/worksheets/sheet${fallbackIndex}.xml`;
    fallbackIndex += 1;
    const sheetXml = zip.readText(path);
    const rows = sheetXml ? parseSheetRows(sheetXml, sharedStrings) : [];
    sheets.push({ name, rows });
  }
  return { sheets };
}

export function formatRowsAsMarkdown(rows, startRowNumber = 1) {
  if (!rows.length) return "（工作表为空）";
  const width = Math.max(1, ...rows.map((r) => r.length));
  const clean = (value) => String(value ?? "").replace(/\|/g, "\\|");
  const header = Array.from({ length: width }, (_, i) => clean(rows[0][i] ?? `列${i + 1}`));
  const lines = [
    `| 行 | ${header.join(" | ")} |`,
    `| --- | ${header.map(() => "---").join(" | ")} |`,
  ];
  for (let i = 1; i < rows.length; i += 1) {
    const row = Array.from({ length: width }, (_, col) => clean(rows[i][col] ?? ""));
    lines.push(`| ${startRowNumber + i} | ${row.join(" | ")} |`);
  }
  return lines.join("\n");
}

let cachedPdfEnginePromise = null;

async function getPdfEngine() {
  if (!cachedPdfEnginePromise) {
    cachedPdfEnginePromise = import("@embedpdf/engine").then(({ localEngine }) =>
      localEngine({ runtime: { prefer: "wasm" } }),
    );
  }
  return cachedPdfEnginePromise;
}

export async function shutdownPdfEngine() {
  if (!cachedPdfEnginePromise) return;
  const promise = cachedPdfEnginePromise;
  cachedPdfEnginePromise = null;
  try {
    const engine = await promise;
    await engine.destroy();
  } catch {
    // Ignore shutdown errors.
  }
}

export async function extractPdfPages(buffer, { pageStart = 1, pageEnd } = {}) {
  const engine = await getPdfEngine();
  const doc = await engine.open({ kind: "bytes", bytes: new Uint8Array(buffer) });
  try {
    const list = await doc.pages.list();
    const totalPages = list.pages.length;
    if (totalPages === 0) {
      return { totalPages: 0, pageStart: 1, pageEnd: 0, pages: [], isScanned: true };
    }
    const start = Math.max(1, Math.min(pageStart, totalPages));
    const end = Math.max(start, Math.min(pageEnd ?? Math.min(totalPages, start + 4), totalPages));
    const pages = [];
    let nonEmpty = 0;
    for (let p = start; p <= end; p += 1) {
      const snap = await doc.page(list.pages[p - 1].ref).text.get();
      const text = (snap.text ?? "").replace(/\r\n/g, "\n").trim();
      if (text) nonEmpty += 1;
      pages.push({ page: p, text });
    }
    return { totalPages, pageStart: start, pageEnd: end, pages, isScanned: nonEmpty === 0 };
  } finally {
    await doc.close().catch(() => {});
  }
}

export function detectImageMime(buffer) {
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

export function encodeImageForVision(buffer, nativeImageApi = null) {
  if (buffer.length > MAX_IMAGE_FILE_BYTES) {
    throw new Error("图片文件超过 10 MiB 上限，无法直接发送给模型。");
  }
  const mime = detectImageMime(buffer);
  if (!mime) throw new Error("仅支持 PNG、JPEG 或 WebP 格式图片。");
  if (nativeImageApi && typeof nativeImageApi.createFromBuffer === "function") {
    let img = nativeImageApi.createFromBuffer(buffer);
    if (!img.isEmpty()) {
      let { width, height } = img.getSize();
      const maxEdge = Math.max(width, height);
      if (maxEdge > 1568) {
        const scale = 1568 / maxEdge;
        img = img.resize({
          width: Math.max(1, Math.round(width * scale)),
          height: Math.max(1, Math.round(height * scale)),
          quality: "good",
        });
        ({ width, height } = img.getSize());
      }
      const outMime =
        mime === "image/png" && buffer.length <= 600 * 1024 ? "image/png" : "image/jpeg";
      const encoded = outMime === "image/png" ? img.toPNG() : img.toJPEG(85);
      const dataUrl = `data:${outMime};base64,${encoded.toString("base64")}`;
      if (dataUrl.length <= MAX_VISION_DATA_URL_CHARS) {
        return { dataUrl, width, height, bytes: encoded.length, mime: outMime };
      }
    }
  }
  const dataUrl = `data:${mime};base64,${buffer.toString("base64")}`;
  if (dataUrl.length > MAX_VISION_DATA_URL_CHARS) {
    throw new Error("图片体积过大，请压缩后再查看。");
  }
  return { dataUrl, width: null, height: null, bytes: buffer.length, mime };
}

/**
 * Compact unified diff generator (bounded) for approval cards and session change previews.
 */
export function buildUnifiedDiff(relPath, beforeText, afterText) {
  const beforeLines = beforeText === null ? [] : beforeText.replace(/\r\n/g, "\n").split("\n");
  const afterLines = afterText === null ? [] : afterText.replace(/\r\n/g, "\n").split("\n");
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const beforeChanged = beforeLines.slice(prefix, beforeLines.length - suffix);
  const afterChanged = afterLines.slice(prefix, afterLines.length - suffix);
  if (!beforeChanged.length && !afterChanged.length) return "";
  const ctxBefore = beforeLines.slice(Math.max(0, prefix - 2), prefix);
  const ctxAfter = afterLines.slice(
    afterLines.length - suffix,
    Math.min(afterLines.length, afterLines.length - suffix + 2),
  );
  const startOld = Math.max(1, prefix - ctxBefore.length + 1);
  const startNew = Math.max(1, prefix - ctxBefore.length + 1);
  const out = [
    `--- a/${relPath}`,
    `+++ b/${relPath}`,
    `@@ -${startOld},${ctxBefore.length + beforeChanged.length + ctxAfter.length} +${startNew},${ctxBefore.length + afterChanged.length + ctxAfter.length} @@`,
    ...ctxBefore.map((line) => ` ${line}`),
    ...beforeChanged.map((line) => `-${line}`),
    ...afterChanged.map((line) => `+${line}`),
    ...ctxAfter.map((line) => ` ${line}`),
  ].join("\n");
  return out.length > MAX_DIFF_CHARS ? `${out.slice(0, MAX_DIFF_CHARS)}\n…（Diff 已截取）` : out;
}

export function parseCsvRows(text, maxRows = 300) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  const input = text.replace(/\r\n/g, "\n");
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"' && input[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      row.push(cell.trim());
      if (row.some((item) => item !== "")) rows.push(row);
      if (rows.length >= maxRows) return rows;
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((item) => item !== "")) rows.push(row);
  }
  return rows;
}
