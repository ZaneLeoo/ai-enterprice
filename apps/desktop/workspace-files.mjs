import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import {
  buildUnifiedDiff,
  detectImageMime,
  encodeImageForVision,
  extractDocxLines,
  extractPdfPages,
  extractPptxSlides,
  extractXlsxWorkbook,
  formatRowsAsMarkdown,
  parseCsvRows,
} from "./workspace-parsers.mjs";

export const PERMISSION_MODES = new Set(["ask", "guarded", "allow"]);
export const MAX_WRITE_BYTES = 512 * 1024;
export const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_READ_BYTES = 2 * 1024 * 1024;
const MAX_OFFICE_READ_BYTES = 25 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 512 * 1024;
const MAX_PDF_PREVIEW_BYTES = 16 * 1024 * 1024;
const MAX_TOOL_OUTPUT_CHARS = 28_000;
const MAX_PROJECT_RULES_BYTES = 32 * 1024;
const MAX_PROJECT_RULES_CHARS = 8_000;
const SKIP_WALK_DIRS = new Set(["node_modules", ".venv", "__pycache__", "dist", "build", ".next"]);
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

function matchesPath(left, right) {
  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export function normalizeRelative(value) {
  return value.replace(/\\/g, "/");
}

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/\\/g, "/")
    .replace(/[.+^${}()|[\]]/g, "\\$&")
    .replace(/\*\*/g, "__DOUBLE_STAR__")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/__DOUBLE_STAR__/g, ".*");
  return new RegExp(`(?:^|/)${escaped}$`, "iu");
}

export function safeSegments(value) {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    isAbsolute(value) ||
    value.includes(":") ||
    Array.from(value).some((character) => character.charCodeAt(0) < 32)
  ) {
    throw new Error("请使用工作区内的相对路径。");
  }
  if (value === "." || value === "./" || value === ".\\") return [];
  const trimmed = value.replace(/^(?:\.[\\/])+/, "").replace(/[\\/]+$/, "");
  if (!trimmed) return [];
  const parts = trimmed.split(/[\\/]/u);
  for (const part of parts) {
    if (
      !part ||
      /^\.{1,2}$/u.test(part) ||
      /[. ]$/u.test(part) ||
      /[<>"|?*]/u.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)
    ) {
      throw new Error("目录或文件路径无效。");
    }
    if (
      /^(?:\.git|\.env|\.ssh|\.aws|\.npmrc|id_rsa|id_ed25519)(?:$|[.])/iu.test(part) ||
      /\.(?:pem|key|pfx|p12)$/iu.test(part)
    ) {
      throw new Error("工作区操作不包含凭据与版本库内部文件。");
    }
  }
  return parts;
}

function optionalStat(targetPath) {
  return lstat(targetPath).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

export async function inspect(
  root,
  relativePath,
  { create = false, allowMissingParents = false } = {},
) {
  if (!matchesPath(await realpath(root), root) || !(await lstat(root)).isDirectory()) {
    throw new Error("工作区已变更，请重新选择目录。");
  }
  const rootRemainder = root.slice(parse(root).root.length);
  if (rootRemainder) safeSegments(rootRemainder);
  const parts = safeSegments(relativePath);
  let current = root;
  let stat = await lstat(root);
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    stat = await optionalStat(current);
    const isLast = index === parts.length - 1;
    if (!stat) {
      if ((create && isLast) || allowMissingParents) {
        for (const rest of parts.slice(index + 1)) current = join(current, rest);
        return { path: current, stat: undefined, relativePath: parts.join("/") || "." };
      }
      throw new Error("路径不存在或超出工作区授权。");
    }
    if (
      stat.isSymbolicLink() ||
      (!stat.isFile() && !stat.isDirectory()) ||
      !matchesPath(await realpath(current), current)
    ) {
      throw new Error("路径不存在或超出工作区授权。");
    }
    if (stat.isFile() && stat.nlink > 1) throw new Error("此文件有多个硬链接。");
  }
  return { path: current, stat, relativePath: parts.join("/") || "." };
}

export function checkedRelative(root, value) {
  if (typeof value !== "string") throw new Error("文件路径无效。");
  const local = relative(root, resolve(root, value));
  if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
    throw new Error("路径超出工作区授权。");
  }
  return normalizeRelative(local || ".");
}

async function readBoundedBuffer(filePath, targetStat, maxBytes) {
  if (targetStat.size > maxBytes) {
    throw new Error(`文件超出单次读取上限（${Math.round(maxBytes / (1024 * 1024))} MiB）。`);
  }
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.ino !== targetStat.ino ||
      stat.dev !== targetStat.dev
    ) {
      throw new Error("读取前文件已变更。");
    }
    const buf = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(buf, offset, stat.size - offset, offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return buf.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function decodeUtf8Strict(buffer) {
  if (buffer.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return null;
  }
}

export async function listDirectory(root, relPath = ".") {
  const target = await inspect(root, relPath);
  if (!target.stat?.isDirectory()) throw new Error("请选择有效的目录。");
  const entries = await readdir(target.path, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    if (!entry.isFile() && !entry.isDirectory()) continue;
    try {
      safeSegments(entry.name);
    } catch {
      continue;
    }
    const childRel =
      target.relativePath === "." ? entry.name : `${target.relativePath}/${entry.name}`;
    const childFull = join(target.path, entry.name);
    const stat = await optionalStat(childFull);
    if (!stat || stat.isSymbolicLink()) continue;
    results.push({
      name: entry.name,
      relativePath: childRel,
      type: entry.isDirectory() ? "directory" : "file",
      size: entry.isFile() ? stat.size : 0,
      mtimeMs: stat.mtimeMs,
      ext: entry.isFile() ? extname(entry.name).toLowerCase() : "",
    });
    if (results.length >= 250) break;
  }
  results.sort((a, b) => {
    if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name, "zh-CN");
  });
  return results;
}

async function walkWorkspaceFiles(root, startRel = ".", { maxFiles = 400, pattern } = {}) {
  const matcher = pattern ? globToRegExp(pattern) : null;
  const start = await inspect(root, startRel);
  if (start.stat?.isFile()) {
    return !matcher || matcher.test(start.relativePath)
      ? [{ relativePath: start.relativePath, fullPath: start.path, stat: start.stat }]
      : [];
  }
  if (!start.stat?.isDirectory()) return [];
  const found = [];
  const queue = [{ rel: start.relativePath, full: start.path }];
  let visitedDirs = 0;
  while (queue.length > 0 && found.length < maxFiles && visitedDirs < 200) {
    const dir = queue.shift();
    visitedDirs += 1;
    let entries;
    try {
      entries = await readdir(dir.full, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (found.length >= maxFiles) break;
      if (!entry.isFile() && !entry.isDirectory()) continue;
      if (entry.isDirectory() && SKIP_WALK_DIRS.has(entry.name)) continue;
      try {
        safeSegments(entry.name);
      } catch {
        continue;
      }
      const childRel = dir.rel === "." ? entry.name : `${dir.rel}/${entry.name}`;
      const childFull = join(dir.full, entry.name);
      const stat = await optionalStat(childFull);
      if (!stat || stat.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        queue.push({ rel: childRel, full: childFull });
      } else if (!matcher || matcher.test(childRel)) {
        found.push({ relativePath: childRel, fullPath: childFull, stat });
      }
    }
  }
  return found;
}

function paginateLines(lines, startLine = 1, lineCount = 200) {
  const total = lines.length;
  const start = Math.max(1, Math.min(startLine ?? 1, Math.max(1, total)));
  const count = Math.max(1, Math.min(lineCount ?? 200, 500));
  const end = Math.min(total, start + count - 1);
  const body = [];
  let chars = 0;
  let actualEnd = start - 1;
  for (let i = start; i <= end; i += 1) {
    const formatted = `${i}: ${lines[i - 1] ?? ""}`;
    if (chars + formatted.length > MAX_TOOL_OUTPUT_CHARS && body.length > 0) break;
    body.push(formatted);
    chars += formatted.length + 1;
    actualEnd = i;
  }
  const footer =
    actualEnd < total
      ? `\n[已显示第 ${start}–${actualEnd} 行，共 ${total} 行；如需继续阅读请传 start_line=${actualEnd + 1}]`
      : `\n[共 ${total} 行，已到文件末尾]`;
  return body.join("\n") + footer;
}

async function searchFiles(root, relPath, query, pattern) {
  if (!query || !query.trim()) throw new Error("请提供搜索关键词。");
  const needle = query.trim().toLowerCase();
  const files = await walkWorkspaceFiles(root, relPath, { maxFiles: 300, pattern });
  const hits = [];
  for (const file of files) {
    if (hits.length >= 40) break;
    const ext = extname(file.relativePath).toLowerCase();
    try {
      if (ext === ".pdf" && file.stat.size <= MAX_OFFICE_READ_BYTES) {
        const buf = await readBoundedBuffer(file.fullPath, file.stat, MAX_OFFICE_READ_BYTES);
        const parsed = await extractPdfPages(buf, { pageStart: 1, pageEnd: 30 });
        for (const page of parsed.pages) {
          if (hits.length >= 40) break;
          const idx = page.text.toLowerCase().indexOf(needle);
          if (idx >= 0) {
            const snippet = page.text.slice(Math.max(0, idx - 60), idx + 140).replace(/\s+/g, " ");
            hits.push(`${file.relativePath} (第 ${page.page} 页): ${snippet}`);
          }
        }
      } else if (ext === ".docx" && file.stat.size <= MAX_OFFICE_READ_BYTES) {
        const buf = await readBoundedBuffer(file.fullPath, file.stat, MAX_OFFICE_READ_BYTES);
        const lines = extractDocxLines(buf);
        for (let i = 0; i < lines.length && hits.length < 40; i += 1) {
          if (lines[i].toLowerCase().includes(needle)) {
            hits.push(`${file.relativePath}:${i + 1}: ${lines[i].slice(0, 180)}`);
          }
        }
      } else if (ext === ".pptx" && file.stat.size <= MAX_OFFICE_READ_BYTES) {
        const buf = await readBoundedBuffer(file.fullPath, file.stat, MAX_OFFICE_READ_BYTES);
        const deck = extractPptxSlides(buf);
        for (const slide of deck.slides) {
          if (hits.length >= 40) break;
          const idx = slide.text.toLowerCase().indexOf(needle);
          if (idx >= 0) {
            const snippet = slide.text.slice(Math.max(0, idx - 60), idx + 140).replace(/\s+/g, " ");
            hits.push(`${file.relativePath} (第 ${slide.slide} 页): ${snippet}`);
          }
        }
      } else if (ext === ".xlsx" && file.stat.size <= MAX_OFFICE_READ_BYTES) {
        const buf = await readBoundedBuffer(file.fullPath, file.stat, MAX_OFFICE_READ_BYTES);
        const wb = extractXlsxWorkbook(buf);
        for (const sheet of wb.sheets) {
          for (let r = 0; r < sheet.rows.length && hits.length < 40; r += 1) {
            const joined = sheet.rows[r].join(" | ");
            if (joined.toLowerCase().includes(needle)) {
              hits.push(
                `${file.relativePath} [${sheet.name} 第 ${r + 1} 行]: ${joined.slice(0, 180)}`,
              );
            }
          }
        }
      } else if (!IMAGE_EXTENSIONS.has(ext) && file.stat.size <= MAX_TEXT_READ_BYTES) {
        const buf = await readBoundedBuffer(file.fullPath, file.stat, MAX_TEXT_READ_BYTES);
        const text = decodeUtf8Strict(buf);
        if (text === null) continue;
        const lines = text.replace(/\r\n/g, "\n").split("\n");
        for (let i = 0; i < lines.length && hits.length < 40; i += 1) {
          if (lines[i].toLowerCase().includes(needle)) {
            hits.push(`${file.relativePath}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
          }
        }
      }
    } catch {
      // Skip unreadable files during search so one corrupt file doesn't abort workspace search.
    }
  }
  if (!hits.length) return `未在 ${relPath} 中找到包含「${query}」的内容。`;
  return `找到 ${hits.length} 处匹配${hits.length >= 40 ? "（仅展示前 40 条）" : ""}：\n${hits.join("\n")}`.slice(
    0,
    MAX_TOOL_OUTPUT_CHARS,
  );
}

async function readWorkspaceFile(root, task, nativeImageApi = null) {
  const target = await inspect(root, task.path);
  if (!target.stat?.isFile()) throw new Error("请选择工作区内的文件。");
  const ext = extname(target.path).toLowerCase();

  if (IMAGE_EXTENSIONS.has(ext)) {
    if (!task.allow_vision) {
      throw new Error(
        "当前模型未启用图片输入能力，请切换到支持视觉的模型或在后台模型配置中开启图片输入后再查看此图片。",
      );
    }
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const encoded = encodeImageForVision(buf, nativeImageApi);
    const dims =
      encoded.width && encoded.height ? `${encoded.width}×${encoded.height}` : "原始尺寸";
    return {
      text: `已读取本地图片 ${target.relativePath}（${dims}，${Math.round(encoded.bytes / 1024)} KB）。图片内容已附加到当前推理上下文，请直接观察并分析。`,
      image_data_url: encoded.dataUrl,
    };
  }

  if (ext === ".pdf") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const parsed = await extractPdfPages(buf, {
      pageStart: task.page_start ?? 1,
      pageEnd: task.page_end ?? undefined,
    });
    if (parsed.totalPages === 0 || parsed.isScanned) {
      return {
        text: `PDF 文件 ${target.relativePath}（共 ${parsed.totalPages} 页）未提取到可选文本层，可能为纯扫描件。当前版本仅在本地解析文本型 PDF。`,
      };
    }
    const sections = parsed.pages.map(
      (item) =>
        `--- 第 ${item.page} / ${parsed.totalPages} 页 ---\n${item.text || "（本页无文本）"}`,
    );
    const body = sections.join("\n\n").slice(0, MAX_TOOL_OUTPUT_CHARS);
    const more =
      parsed.pageEnd < parsed.totalPages
        ? `\n\n[已读取第 ${parsed.pageStart}–${parsed.pageEnd} 页，共 ${parsed.totalPages} 页；如需继续请传 page_start=${parsed.pageEnd + 1}]`
        : `\n\n[共 ${parsed.totalPages} 页，已读完]`;
    return { text: body + more };
  }

  if (ext === ".docx") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const lines = extractDocxLines(buf);
    if (!lines.length) return { text: `Word 文档 ${target.relativePath} 未包含可读取的文本内容。` };
    return {
      text: `Word 文档 ${target.relativePath}（已本地提取为 Markdown）：\n${paginateLines(lines, task.start_line ?? 1, task.line_count ?? 180)}`,
    };
  }

  if (ext === ".pptx") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const deck = extractPptxSlides(buf);
    const start = Math.max(1, Math.min(task.page_start ?? 1, deck.totalSlides));
    const end = Math.max(start, Math.min(task.page_end ?? start + 9, start + 19, deck.totalSlides));
    const selected = deck.slides.slice(start - 1, end);
    const sections = selected.map(
      (item) =>
        `--- 第 ${item.slide} / ${deck.totalSlides} 页 ---\n${item.text || "（本页无可选文本）"}`,
    );
    const body = sections.join("\n\n").slice(0, MAX_TOOL_OUTPUT_CHARS);
    const more =
      end < deck.totalSlides
        ? `\n\n[已读取第 ${start}–${end} 页，共 ${deck.totalSlides} 页；如需继续请传 page_start=${end + 1}]`
        : `\n\n[共 ${deck.totalSlides} 页，已读完]`;
    return { text: `PPT 文档 ${target.relativePath}（已本地提取文本与表格）：\n\n${body}${more}` };
  }

  if (ext === ".xlsx") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const wb = extractXlsxWorkbook(buf);
    if (!wb.sheets.length) return { text: `Excel 文件 ${target.relativePath} 不包含工作表。` };
    const overview = wb.sheets.map((s) => `${s.name}（${s.rows.length} 行）`).join("、");
    const selected = task.sheet ? wb.sheets.find((s) => s.name === task.sheet) : wb.sheets[0];
    if (!selected) {
      throw new Error(`未找到工作表「${task.sheet}」，可用工作表：${overview}`);
    }
    const start = Math.max(1, task.row_start ?? 1);
    const count = Math.max(1, Math.min(task.row_count ?? 80, 300));
    const slice = selected.rows.slice(start - 1, start - 1 + count);
    const headerNote = `Excel 文件 ${target.relativePath}｜工作表：${overview}\n当前工作表：${selected.name}（第 ${start}–${Math.min(selected.rows.length, start + slice.length - 1)} 行 / 共 ${selected.rows.length} 行）\n\n`;
    const table = formatRowsAsMarkdown(slice, start);
    const more =
      start - 1 + slice.length < selected.rows.length
        ? `\n\n[如需继续阅读请传 sheet="${selected.name}", row_start=${start + slice.length}]`
        : "";
    return { text: (headerNote + table).slice(0, MAX_TOOL_OUTPUT_CHARS) + more };
  }

  const buf = await readBoundedBuffer(target.path, target.stat, MAX_TEXT_READ_BYTES);
  const text = decodeUtf8Strict(buf);
  if (text === null) {
    throw new Error(
      `文件 ${target.relativePath} 为二进制格式，当前仅支持 UTF-8 文本、PDF、DOCX、XLSX 和图片。`,
    );
  }
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  return {
    text: `文件 ${target.relativePath}：\n${paginateLines(lines, task.start_line ?? 1, task.line_count ?? 200)}`,
  };
}

/**
 * Direct local preview for the Chat Right-Side Workspace Panel (never traverses the server).
 */
export async function readLocalPreview(root, relPath) {
  const target = await inspect(root, relPath);
  if (!target.stat?.isFile()) throw new Error("请选择有效的文件。");
  const ext = extname(target.path).toLowerCase();
  const base = {
    relativePath: target.relativePath,
    size: target.stat.size,
    mtimeMs: target.stat.mtimeMs,
    ext,
  };

  if (IMAGE_EXTENSIONS.has(ext)) {
    const buf = await readBoundedBuffer(target.path, target.stat, 10 * 1024 * 1024);
    const mime = detectImageMime(buf);
    if (!mime) throw new Error("图片格式无效。");
    return {
      ...base,
      kind: "image",
      mimeType: mime,
      dataUrl: `data:${mime};base64,${buf.toString("base64")}`,
    };
  }

  if (ext === ".pdf") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_PDF_PREVIEW_BYTES);
    return { ...base, kind: "pdf", base64: buf.toString("base64") };
  }

  if (ext === ".xlsx") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const wb = extractXlsxWorkbook(buf);
    return {
      ...base,
      kind: "spreadsheet",
      sheets: wb.sheets.map((s) => ({
        name: s.name,
        totalRows: s.rows.length,
        rows: s.rows.slice(0, 200),
      })),
    };
  }

  if (ext === ".docx") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const lines = extractDocxLines(buf);
    return {
      ...base,
      kind: "markdown",
      content: lines.join("\n\n").slice(0, MAX_PREVIEW_BYTES),
      truncated: lines.join("\n\n").length > MAX_PREVIEW_BYTES,
    };
  }

  if (ext === ".pptx") {
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_OFFICE_READ_BYTES);
    const deck = extractPptxSlides(buf);
    const rendered = deck.slides
      .map(
        (slide) =>
          `## 第 ${slide.slide} 页\n\n${slide.lines.length ? slide.lines.join("\n\n") : "（本页无文本）"}`,
      )
      .join("\n\n---\n\n");
    return {
      ...base,
      kind: "markdown",
      content: rendered.slice(0, MAX_PREVIEW_BYTES),
      truncated: rendered.length > MAX_PREVIEW_BYTES,
    };
  }

  const handle = await open(target.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    const limit = Math.min(stat.size, MAX_PREVIEW_BYTES);
    const buf = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buf, 0, limit, 0);
    const slice = buf.subarray(0, bytesRead);
    const text = decodeUtf8Strict(slice);
    if (text === null) {
      return { ...base, kind: "binary", message: "此文件为二进制格式，可点击用系统默认软件打开。" };
    }
    const truncated = bytesRead < stat.size;
    if (ext === ".csv") {
      return {
        ...base,
        kind: "spreadsheet",
        sheets: [
          { name: "CSV", totalRows: text.split("\n").length, rows: parseCsvRows(text, 200) },
        ],
        truncated,
      };
    }
    if (ext === ".md" || ext === ".markdown") {
      return { ...base, kind: "markdown", content: text, truncated };
    }
    if (ext === ".json") {
      return { ...base, kind: "json", content: text, truncated };
    }
    return { ...base, kind: "code", content: text, truncated };
  } finally {
    await handle.close();
  }
}

async function ensureParentDirs(root, relPath) {
  const parts = safeSegments(relPath);
  if (parts.length <= 1) return;
  let current = root;
  for (const dir of parts.slice(0, -1)) {
    current = join(current, dir);
    const stat = await optionalStat(current);
    if (!stat) {
      await mkdir(current);
    } else if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("目标父目录无效或包含符号链接。");
    }
  }
}

async function atomicWriteUtf8(targetPath, content, existingStat) {
  if (!existingStat) {
    await writeFile(targetPath, content, { flag: "wx", mode: 0o600 });
    return;
  }
  const temp = join(dirname(targetPath), `.eap-write-${randomUUID()}.tmp`);
  try {
    await writeFile(temp, content, { flag: "wx", mode: existingStat.mode & 0o777 });
    const latest = await lstat(targetPath);
    if (latest.mtimeMs !== existingStat.mtimeMs || latest.ino !== existingStat.ino) {
      throw new Error("文件已由其他操作修改，请重试。");
    }
    await rename(temp, targetPath);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export async function performFileTask(
  root,
  mode,
  task,
  confirm,
  { alive = () => true, validate = async () => {}, nativeImageApi = null } = {},
) {
  if (
    !PERMISSION_MODES.has(mode) ||
    !["list", "search", "read", "edit", "write", "rename", "delete"].includes(task.operation) ||
    !Number.isFinite(task.expires_at)
  ) {
    throw new Error("工作区任务参数无效。");
  }
  const ensureActive = () => {
    if (!alive() || Date.now() >= task.expires_at * 1000) {
      throw new Error("工作区授权或任务已过期。");
    }
  };
  ensureActive();

  const mutating = ["edit", "write", "rename", "delete"].includes(task.operation);
  const needsApproval = mode === "ask" || (mode === "guarded" && mutating);

  // Pre-flight inspection + diff computation BEFORE asking for user approval!
  let target;
  let diff = null;
  let nextContent = null;
  let previousContent = null;
  let renameTarget = null;
  let existed = false;

  if (task.operation === "list" || task.operation === "search" || task.operation === "read") {
    target = await inspect(root, task.path);
  } else if (task.operation === "edit") {
    target = await inspect(root, task.path);
    if (!target.stat?.isFile()) throw new Error("要编辑的目标文件不存在。");
    if (typeof task.old_text !== "string" || !task.old_text || typeof task.new_text !== "string") {
      throw new Error("编辑参数不完整。");
    }
    const buf = await readBoundedBuffer(target.path, target.stat, MAX_WRITE_BYTES);
    const before = decodeUtf8Strict(buf);
    if (before === null) throw new Error("仅支持编辑 UTF-8 文本文件。");
    const first = before.indexOf(task.old_text);
    if (first < 0) throw new Error("未在文件中找到完全匹配的 old_text。");
    if (before.indexOf(task.old_text, first + 1) >= 0) {
      throw new Error("old_text 在文件中出现多次，请补充更多上下文以确保唯一匹配。");
    }
    previousContent = before;
    nextContent =
      before.slice(0, first) + task.new_text + before.slice(first + task.old_text.length);
    if (Buffer.byteLength(nextContent, "utf8") > MAX_WRITE_BYTES) {
      throw new Error("编辑后文件超出单次写入上限（512 KB）。");
    }
    diff = buildUnifiedDiff(target.relativePath, before, nextContent);
    existed = true;
  } else if (task.operation === "write") {
    target = await inspect(root, task.path, { create: true, allowMissingParents: true });
    if (target.stat?.isDirectory()) throw new Error("目标路径是目录，无法覆写为文件。");
    if (
      typeof task.content !== "string" ||
      task.content.includes("\0") ||
      Buffer.byteLength(task.content, "utf8") > MAX_WRITE_BYTES
    ) {
      throw new Error("写入仅支持 512 KB 以内的 UTF-8 文本文件。");
    }
    let before = null;
    if (target.stat?.isFile()) {
      const existingBuf = await readBoundedBuffer(target.path, target.stat, MAX_WRITE_BYTES);
      before = decodeUtf8Strict(existingBuf);
      if (before === null) throw new Error("不允许覆盖二进制文件。");
      previousContent = before;
      existed = true;
    }
    nextContent = task.content;
    diff = buildUnifiedDiff(target.relativePath, before, nextContent);
  } else if (task.operation === "rename") {
    target = await inspect(root, task.path);
    if (!target.stat) throw new Error("源文件不存在。");
    if (typeof task.new_path !== "string" || !task.new_path) {
      throw new Error("请提供重命名后的目标路径。");
    }
    renameTarget = await inspect(root, task.new_path, { create: true, allowMissingParents: true });
    if (renameTarget.stat) throw new Error("目标路径已存在，不允许覆盖。");
    existed = true;
  } else if (task.operation === "delete") {
    target = await inspect(root, task.path);
    if (!target.stat?.isFile()) throw new Error("仅支持删除工作区内的单个文件，不支持删除目录。");
    existed = true;
  }

  if (needsApproval) {
    const decision = await confirm({
      operation: task.operation,
      path: target.relativePath,
      newPath: renameTarget?.relativePath ?? null,
      exists: existed,
      diff,
      query: task.query ?? null,
    });
    if (!decision?.approved) {
      throw new Error("用户拒绝了本次本地文件操作。");
    }
  }

  await validate();
  ensureActive();

  if (task.operation === "list") {
    if (task.pattern) {
      const files = await walkWorkspaceFiles(root, task.path, {
        maxFiles: 250,
        pattern: task.pattern,
      });
      if (!files.length)
        return { text: `在 ${target.relativePath} 下未找到匹配「${task.pattern}」的文件。` };
      return {
        text: files
          .map((item) => `文件 ${item.relativePath} (${item.stat.size} B)`)
          .join("\n")
          .slice(0, MAX_TOOL_OUTPUT_CHARS),
      };
    }
    const entries = await listDirectory(root, task.path);
    if (!entries.length) return { text: `目录 ${target.relativePath} 为空。` };
    return {
      text: entries
        .map((entry) =>
          entry.type === "directory"
            ? `目录 ${entry.relativePath}/`
            : `文件 ${entry.relativePath} (${entry.size} B)`,
        )
        .join("\n")
        .slice(0, MAX_TOOL_OUTPUT_CHARS),
    };
  }

  if (task.operation === "search") {
    const text = await searchFiles(root, task.path, task.query, task.pattern);
    return { text };
  }

  if (task.operation === "read") {
    return readWorkspaceFile(root, task, nativeImageApi);
  }

  if (task.operation === "edit" || task.operation === "write") {
    const current = await inspect(root, task.path, { create: true, allowMissingParents: true });
    if (
      Boolean(current.stat) !== Boolean(target.stat) ||
      current.stat?.mtimeMs !== target.stat?.mtimeMs ||
      current.stat?.ino !== target.stat?.ino
    ) {
      throw new Error("确认期间文件发生变化，请重新发起操作。");
    }
    await ensureParentDirs(root, task.path);
    ensureActive();
    await atomicWriteUtf8(current.path, nextContent, current.stat);
    const bytes = Buffer.byteLength(nextContent, "utf8");
    const action = task.operation === "edit" ? "edited" : existed ? "written" : "created";
    return {
      text:
        action === "created"
          ? `已创建 ${current.relativePath}（${bytes} 字节）`
          : action === "edited"
            ? `已编辑 ${current.relativePath}（${bytes} 字节）`
            : `已更新 ${current.relativePath}（${bytes} 字节）`,
      change: {
        path: current.relativePath,
        action,
        diff: diff ?? undefined,
        bytes,
      },
      undoSnapshot:
        action === "created"
          ? { action: "created", path: current.relativePath }
          : { action, path: current.relativePath, previousContent: previousContent ?? "" },
    };
  }

  if (task.operation === "rename") {
    await ensureParentDirs(root, task.new_path);
    const freshTarget = await inspect(root, task.new_path, {
      create: true,
      allowMissingParents: true,
    });
    if (freshTarget.stat) throw new Error("目标路径已存在。");
    await rename(target.path, freshTarget.path);
    return {
      text: `已将 ${target.relativePath} 重命名为 ${freshTarget.relativePath}`,
      change: {
        path: target.relativePath,
        action: "renamed",
        new_path: freshTarget.relativePath,
      },
      undoSnapshot: {
        action: "renamed",
        path: target.relativePath,
        newPath: freshTarget.relativePath,
      },
    };
  }

  // delete
  const fresh = await inspect(root, task.path);
  if (fresh.stat?.ino !== target.stat?.ino || fresh.stat?.mtimeMs !== target.stat?.mtimeMs) {
    throw new Error("确认期间文件发生变化，已中止删除。");
  }
  let deletedBase64 = null;
  if (fresh.stat && fresh.stat.size <= MAX_WRITE_BYTES) {
    try {
      const buf = await readBoundedBuffer(fresh.path, fresh.stat, MAX_WRITE_BYTES);
      deletedBase64 = buf.toString("base64");
    } catch {
      deletedBase64 = null;
    }
  }
  await unlink(fresh.path);
  return {
    text: `已删除 ${fresh.relativePath}`,
    change: {
      path: fresh.relativePath,
      action: "deleted",
    },
    ...(deletedBase64 !== null
      ? {
          undoSnapshot: {
            action: "deleted",
            path: fresh.relativePath,
            previousBufferBase64: deletedBase64,
          },
        }
      : {}),
  };
}

export async function undoWorkspaceChange(root, snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    throw new Error("缺少可恢复的文件快照。");
  }
  if (snapshot.action === "created") {
    const target = await inspect(root, snapshot.path);
    if (!target.stat?.isFile()) {
      throw new Error(`文件 ${snapshot.path} 已不存在，无需撤销。`);
    }
    await unlink(target.path);
    return { ok: true, message: `已撤销新建并移除 ${target.relativePath}` };
  }
  if (snapshot.action === "edited" || snapshot.action === "written") {
    await ensureParentDirs(root, snapshot.path);
    const target = await inspect(root, snapshot.path, { create: true, allowMissingParents: true });
    if (target.stat?.isDirectory()) throw new Error("目标路径已变为目录，无法恢复。");
    await atomicWriteUtf8(target.path, String(snapshot.previousContent ?? ""), target.stat);
    return { ok: true, message: `已将 ${target.relativePath} 恢复至修改前版本` };
  }
  if (snapshot.action === "renamed") {
    const from = await inspect(root, snapshot.newPath);
    if (!from.stat) throw new Error(`文件 ${snapshot.newPath} 已不存在，无法恢复原文件名。`);
    await ensureParentDirs(root, snapshot.path);
    const to = await inspect(root, snapshot.path, { create: true, allowMissingParents: true });
    if (to.stat) throw new Error(`原路径 ${snapshot.path} 已存在同名文件，已中止恢复。`);
    await rename(from.path, to.path);
    return { ok: true, message: `已将 ${from.relativePath} 恢复为 ${to.relativePath}` };
  }
  if (snapshot.action === "deleted" && typeof snapshot.previousBufferBase64 === "string") {
    await ensureParentDirs(root, snapshot.path);
    const target = await inspect(root, snapshot.path, { create: true, allowMissingParents: true });
    if (target.stat) throw new Error(`原路径 ${snapshot.path} 已存在新文件，已中止恢复。`);
    const buf = Buffer.from(snapshot.previousBufferBase64, "base64");
    await writeFile(target.path, buf, { flag: "wx", mode: 0o600 });
    return { ok: true, message: `已恢复被删除的文件 ${target.relativePath}` };
  }
  throw new Error("当前变更不支持一键恢复。");
}

export async function readRawFilePath(root, relPath) {
  const target = await inspect(root, relPath);
  if (!target.stat) throw new Error("文件或目录不存在。");
  return target.path;
}

export async function readSmallFileText(root, relPath) {
  const target = await inspect(root, relPath);
  if (!target.stat?.isFile()) throw new Error("目标不是文件。");
  const buf = await readFile(target.path);
  return decodeUtf8Strict(buf);
}

/**
 * Read-only loader for workspace-root AGENTS.md project rules (V2-06).
 * Rejects symlinks/hardlinks/binary files and enforces strict size & char bounds.
 */
export async function readWorkspaceProjectRules(root) {
  const rootCheck = await inspect(root, ".");
  if (!rootCheck.stat?.isDirectory()) return null;
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const exact = entries.find((entry) => entry.isFile() && entry.name === "AGENTS.md");
  const fallback =
    exact ?? entries.find((entry) => entry.isFile() && entry.name.toLowerCase() === "agents.md");
  if (!fallback) return null;
  let inspected;
  try {
    inspected = await inspect(root, fallback.name);
  } catch {
    return null;
  }
  if (!inspected.stat?.isFile()) return null;
  let buf;
  let truncatedByBytes = false;
  if (inspected.stat.size > MAX_PROJECT_RULES_BYTES) {
    const handle = await open(inspected.path, constants.O_RDONLY);
    try {
      const slice = Buffer.alloc(MAX_PROJECT_RULES_BYTES);
      const { bytesRead } = await handle.read(slice, 0, MAX_PROJECT_RULES_BYTES, 0);
      buf = slice.subarray(0, bytesRead);
      truncatedByBytes = true;
    } finally {
      await handle.close();
    }
  } else {
    buf = await readFile(inspected.path);
  }
  if (buf.includes(0)) return null;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: !truncatedByBytes }).decode(buf);
  } catch {
    return null;
  }
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return null;
  const truncated = truncatedByBytes || trimmed.length > MAX_PROJECT_RULES_CHARS;
  return {
    filename: fallback.name,
    content: trimmed.slice(0, MAX_PROJECT_RULES_CHARS).trimEnd(),
    bytes: inspected.stat.size,
    truncated,
  };
}

export function sanitizeArtifactFilename(rawName) {
  const base = String(rawName ?? "")
    .split(/[\\/]/u)
    .pop()
    ?.trim();
  const withoutControls = Array.from(base || "")
    .map((ch) => (ch.charCodeAt(0) < 32 ? "_" : ch))
    .join("");
  const cleaned = withoutControls
    .replace(/[<>:"|?*]/gu, "_")
    .replace(/^\.+/u, "")
    .replace(/[. ]+$/u, "")
    .trim();
  let candidate = cleaned || "document.bin";
  const ext = extname(candidate);
  const stem = ext ? candidate.slice(0, -ext.length) : candidate;
  if (
    /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/iu.test(stem) ||
    /^(?:\.git|\.env|\.ssh|\.aws|\.npmrc|id_rsa|id_ed25519)$/iu.test(stem) ||
    /\.(?:pem|key|pfx|p12)$/iu.test(candidate)
  ) {
    candidate = `eap-${candidate.replace(/\.(?:pem|key|pfx|p12)$/iu, ".bin")}`;
  }
  const parts = safeSegments(candidate);
  if (parts.length !== 1) throw new Error("生成文件名不合法。");
  return parts[0];
}

export async function pickAvailableRelativePath(root, desiredFilename) {
  const safeName = sanitizeArtifactFilename(desiredFilename);
  const ext = extname(safeName);
  const stem = ext ? safeName.slice(0, -ext.length) : safeName;
  const first = await inspect(root, safeName, { create: true });
  if (!first.stat) return first.relativePath;
  for (let i = 1; i <= 99; i += 1) {
    const numbered = `${stem} (${i})${ext}`;
    const candidate = await inspect(root, numbered, { create: true });
    if (!candidate.stat) return candidate.relativePath;
  }
  const fallback = `${stem}-${randomUUID().slice(0, 8)}${ext}`;
  const candidate = await inspect(root, fallback, { create: true });
  return candidate.relativePath;
}

export async function saveBinaryToWorkspace(root, desiredFilename, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error("文件内容为空，无法保存到本地工作区。");
  }
  if (buffer.length > MAX_ARTIFACT_BYTES) {
    throw new Error("文件超过本地工作区单文件大小限制（50 MB）。");
  }
  const relativePath = await pickAvailableRelativePath(root, desiredFilename);
  const target = await inspect(root, relativePath, { create: true });
  if (target.stat) throw new Error("目标文件已存在，请重试保存。");
  await writeFile(target.path, buffer, { flag: "wx", mode: 0o600 });
  return { relativePath: target.relativePath, bytes: buffer.length };
}
