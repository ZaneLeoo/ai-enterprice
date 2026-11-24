import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import {
  listDirectory,
  performFileTask,
  readLocalPreview,
  readWorkspaceProjectRules,
  safeSegments,
  sanitizeArtifactFilename,
  saveBinaryToWorkspace,
  undoWorkspaceChange,
} from "./workspace-files.mjs";
import { shutdownPdfEngine } from "./workspace-parsers.mjs";
import {
  ALLOWED_GLOBAL_SHORTCUTS,
  loadDesktopState,
  normalizeDesktopPreferences,
  saveDesktopState,
} from "./window-state.mjs";

/** Build a valid minimal ZIP archive in memory (for DOCX/XLSX test fixtures). */
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const compressed = deflateRawSync(raw);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    locals.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length + compressed.length;
  }
  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDir, eocd]);
}

function makeSampleDocx() {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>月度项目总结</w:t></w:r></w:p>
    <w:p><w:r><w:t>本月完成桌面工作区方案评审与测试。</w:t></w:r></w:p>
    <w:tbl>
      <w:tr><w:tc><w:p><w:r><w:t>指标</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>数值</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>达标率</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>98.5%</w:t></w:r></w:p></w:tc></w:tr>
    </w:tbl>
  </w:body>
</w:document>`;
  return buildZip({ "word/document.xml": xml });
}

function makeSampleXlsx() {
  return buildZip({
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="销售明细" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<?xml version="1.0"?><sst><si><t>地区</t></si><si><t>金额</t></si><si><t>华东区</t></si></sst>`,
    "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
      <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>128000</v></c></row>
    </sheetData></worksheet>`,
  });
}

function makeSamplePdf() {
  return Buffer.from(
    "%PDF-1.4\n" +
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n" +
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n" +
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n" +
      "4 0 obj << /Length 44 >> stream\nBT /F1 18 Tf 40 80 Td (EAP Local PDF) Tj ET\nendstream endobj\n" +
      "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n" +
      "xref\n0 6\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000241 00000 n \n0000000335 00000 n \n" +
      "trailer << /Size 6 /Root 1 0 R >>\nstartxref\n405\n%%EOF",
  );
}

// 1x1 transparent PNG
const SAMPLE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const future = () => Math.floor(Date.now() / 1000) + 120;

describe("桌面本地工作区文件执行器与本地解析", () => {
  after(async () => {
    await shutdownPdfEngine();
  });

  it("拒绝目录穿越、凭据文件、版本库与 Windows 保留名", () => {
    assert.throws(() => safeSegments("../secret.txt"));
    assert.throws(() => safeSegments(".env"));
    assert.throws(() => safeSegments(".git/config"));
    assert.throws(() => safeSegments("certs/server.key"));
    assert.throws(() => safeSegments("CON.txt"));
    assert.deepEqual(safeSegments("docs/plan.md"), ["docs", "plan.md"]);
  });

  it("支持三档权限（方案 A）：guarded 默认自动读并拦截写、ask 全部确认、allow 直接写", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eap-ws-"));
    try {
      await writeFile(join(dir, "notes.md"), "第一行\n旧内容\n第三行\n", "utf8");
      const confirmations = [];
      const confirmApprove = async (details) => {
        confirmations.push(details);
        return { approved: true };
      };
      const confirmReject = async (details) => {
        confirmations.push(details);
        return { approved: false };
      };

      // guarded (Tier 2 default): read runs without confirmation
      const readRes = await performFileTask(
        dir,
        "guarded",
        { operation: "read", path: "notes.md", expires_at: future() },
        confirmReject,
      );
      assert.match(readRes.text, /旧内容/);
      assert.equal(confirmations.length, 0);

      // guarded: edit asks confirmation with unified diff
      const editRes = await performFileTask(
        dir,
        "guarded",
        {
          operation: "edit",
          path: "notes.md",
          old_text: "旧内容",
          new_text: "新内容",
          expires_at: future(),
        },
        confirmApprove,
      );
      assert.equal(confirmations.length, 1);
      assert.match(confirmations[0].diff, /-旧内容/);
      assert.match(confirmations[0].diff, /\+新内容/);
      assert.equal(editRes.change.action, "edited");
      assert.match(await readFile(join(dir, "notes.md"), "utf8"), /新内容/);

      // ask (Tier 1): even read requires confirmation
      await assert.rejects(
        () =>
          performFileTask(
            dir,
            "ask",
            { operation: "read", path: "notes.md", expires_at: future() },
            confirmReject,
          ),
        /拒绝/,
      );

      // allow (Tier 3): write & rename & delete execute directly
      confirmations.length = 0;
      const created = await performFileTask(
        dir,
        "allow",
        { operation: "write", path: "sub/draft.md", content: "# 草案\n", expires_at: future() },
        confirmReject,
      );
      assert.equal(confirmations.length, 0);
      assert.equal(created.change.action, "created");

      const renamed = await performFileTask(
        dir,
        "allow",
        {
          operation: "rename",
          path: "sub/draft.md",
          new_path: "sub/final.md",
          expires_at: future(),
        },
        confirmReject,
      );
      assert.equal(renamed.change.action, "renamed");
      assert.equal(renamed.change.new_path, "sub/final.md");

      const deleted = await performFileTask(
        dir,
        "allow",
        { operation: "delete", path: "sub/final.md", expires_at: future() },
        confirmReject,
      );
      assert.equal(deleted.change.action, "deleted");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("本地解析 DOCX、XLSX、PDF、Vision 图片与跨格式关键词搜索及右栏直读预览", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eap-office-"));
    try {
      await writeFile(join(dir, "report.docx"), makeSampleDocx());
      await writeFile(join(dir, "sales.xlsx"), makeSampleXlsx());
      await writeFile(join(dir, "manual.pdf"), makeSamplePdf());
      await writeFile(join(dir, "chart.png"), SAMPLE_PNG);
      await writeFile(join(dir, ".env"), "SECRET=123", "utf8");

      const entries = await listDirectory(dir, ".");
      assert.ok(entries.some((e) => e.name === "report.docx"));
      assert.ok(!entries.some((e) => e.name === ".env"));

      const docx = await performFileTask(
        dir,
        "guarded",
        { operation: "read", path: "report.docx", expires_at: future() },
        async () => ({ approved: true }),
      );
      assert.match(docx.text, /# 月度项目总结/);
      assert.match(docx.text, /98\.5%/);

      const xlsx = await performFileTask(
        dir,
        "guarded",
        { operation: "read", path: "sales.xlsx", sheet: "销售明细", expires_at: future() },
        async () => ({ approved: true }),
      );
      assert.match(xlsx.text, /华东区/);
      assert.match(xlsx.text, /128000/);

      const pdf = await performFileTask(
        dir,
        "guarded",
        { operation: "read", path: "manual.pdf", page_start: 1, page_end: 1, expires_at: future() },
        async () => ({ approved: true }),
      );
      assert.match(pdf.text, /EAP Local PDF/);

      const search = await performFileTask(
        dir,
        "guarded",
        { operation: "search", path: ".", query: "华东区", expires_at: future() },
        async () => ({ approved: true }),
      );
      assert.match(search.text, /sales\.xlsx \[销售明细 第 2 行\]/);

      // Non-vision rejects image read; vision returns base64 dataUrl
      await assert.rejects(
        () =>
          performFileTask(
            dir,
            "guarded",
            { operation: "read", path: "chart.png", allow_vision: false, expires_at: future() },
            async () => ({ approved: true }),
          ),
        /图片输入/,
      );
      const img = await performFileTask(
        dir,
        "guarded",
        { operation: "read", path: "chart.png", allow_vision: true, expires_at: future() },
        async () => ({ approved: true }),
      );
      assert.ok(img.image_data_url.startsWith("data:image/png;base64,"));

      // Direct local preview for right-side workspace panel
      const sheetPreview = await readLocalPreview(dir, "sales.xlsx");
      assert.equal(sheetPreview.kind, "spreadsheet");
      assert.equal(sheetPreview.sheets[0].name, "销售明细");

      const pdfPreview = await readLocalPreview(dir, "manual.pdf");
      assert.equal(pdfPreview.kind, "pdf");
      assert.ok(pdfPreview.base64.length > 20);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("安全落盘云端生成的办公文档并自动处理同名编号与非法文件名", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eap-artifact-save-"));
    try {
      assert.equal(sanitizeArtifactFilename("../dir/季度汇报?.pptx"), "季度汇报_.pptx");
      assert.equal(sanitizeArtifactFilename("CON.pptx"), "eap-CON.pptx");
      assert.equal(sanitizeArtifactFilename(".env"), "env");
      assert.equal(sanitizeArtifactFilename("id_rsa.pem"), "eap-id_rsa.bin");

      const first = await saveBinaryToWorkspace(dir, "hello-world.pptx", makeSampleDocx());
      assert.equal(first.relativePath, "hello-world.pptx");

      const second = await saveBinaryToWorkspace(dir, "hello-world.pptx", makeSampleDocx());
      assert.equal(second.relativePath, "hello-world (1).pptx");

      const third = await saveBinaryToWorkspace(dir, "hello-world.pptx", makeSampleDocx());
      assert.equal(third.relativePath, "hello-world (2).pptx");

      const entries = await listDirectory(dir, ".");
      assert.ok(entries.some((e) => e.name === "hello-world.pptx"));
      assert.ok(entries.some((e) => e.name === "hello-world (1).pptx"));
      assert.ok(entries.some((e) => e.name === "hello-world (2).pptx"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("纯本地解析 PPTX 幻灯片与备注并支持全部变更类型一键撤销", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eap-pptx-undo-"));
    try {
      const samplePptx = buildZip({
        "ppt/slides/slide1.xml":
          "<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>企好AI 季度汇报</a:t></a:r></a:p><a:p><a:r><a:t>核心指标达成 112%</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>",
        "ppt/slides/slide2.xml":
          "<p:sld><p:cSld><p:spTree><p:graphicFrame><a:tbl><a:tr><a:tc><a:p><a:r><a:t>部门</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>进度</a:t></a:r></a:p></a:tc></a:tr><a:tr><a:tc><a:p><a:r><a:t>研发</a:t></a:r></a:p></a:tc><a:tc><a:p><a:r><a:t>已完成</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:graphicFrame></p:spTree></p:cSld></p:sld>",
        "ppt/notesSlides/notesSlide1.xml":
          "<p:notes><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>强调客户满意度提升</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>",
      });
      await writeFile(join(dir, "deck.pptx"), samplePptx);

      const readRes = await performFileTask(
        dir,
        "guarded",
        { operation: "read", path: "deck.pptx", page_start: 1, page_end: 2, expires_at: future() },
        async () => ({ approved: true }),
      );
      assert.match(readRes.text, /企好AI 季度汇报/);
      assert.match(readRes.text, /强调客户满意度提升/);
      assert.match(readRes.text, /\| 研发 \| 已完成 \|/);

      const searchRes = await performFileTask(
        dir,
        "guarded",
        { operation: "search", path: ".", query: "112%", expires_at: future() },
        async () => ({ approved: true }),
      );
      assert.match(searchRes.text, /deck\.pptx \(第 1 页\)/);

      const preview = await readLocalPreview(dir, "deck.pptx");
      assert.equal(preview.kind, "markdown");
      assert.match(preview.content, /## 第 1 页/);
      assert.match(preview.content, /## 第 2 页/);

      // Undo edit -> restores original text
      await writeFile(join(dir, "plan.md"), "旧计划\n", "utf8");
      const edited = await performFileTask(
        dir,
        "allow",
        {
          operation: "edit",
          path: "plan.md",
          old_text: "旧计划",
          new_text: "新计划",
          expires_at: future(),
        },
        async () => ({ approved: true }),
      );
      assert.equal(await readFile(join(dir, "plan.md"), "utf8"), "新计划\n");
      await undoWorkspaceChange(dir, edited.undoSnapshot);
      assert.equal(await readFile(join(dir, "plan.md"), "utf8"), "旧计划\n");

      // Undo create -> removes created file
      const created = await performFileTask(
        dir,
        "allow",
        { operation: "write", path: "temp.md", content: "临时\n", expires_at: future() },
        async () => ({ approved: true }),
      );
      await undoWorkspaceChange(dir, created.undoSnapshot);
      assert.ok(!(await listDirectory(dir, ".")).some((e) => e.name === "temp.md"));

      // Undo rename -> restores old name
      const renamed = await performFileTask(
        dir,
        "allow",
        { operation: "rename", path: "plan.md", new_path: "plan-v2.md", expires_at: future() },
        async () => ({ approved: true }),
      );
      await undoWorkspaceChange(dir, renamed.undoSnapshot);
      assert.ok((await listDirectory(dir, ".")).some((e) => e.name === "plan.md"));

      // Undo delete -> recreates exact file
      const deleted = await performFileTask(
        dir,
        "allow",
        { operation: "delete", path: "plan.md", expires_at: future() },
        async () => ({ approved: true }),
      );
      await undoWorkspaceChange(dir, deleted.undoSnapshot);
      assert.equal(await readFile(join(dir, "plan.md"), "utf8"), "旧计划\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("只读加载工作区根目录 AGENTS.md 并安全截断超长规范", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eap-rules-"));
    try {
      assert.equal(await readWorkspaceProjectRules(dir), null);

      await writeFile(
        join(dir, "AGENTS.md"),
        "# 项目规范\n- 所有接口返回统一使用中文提示。\n",
        "utf8",
      );
      const loaded = await readWorkspaceProjectRules(dir);
      assert.ok(loaded);
      assert.equal(loaded.filename, "AGENTS.md");
      assert.equal(loaded.truncated, false);
      assert.match(loaded.content, /统一使用中文提示/);

      // 超长文件自动按字符上限安全截断
      await writeFile(join(dir, "AGENTS.md"), "规范条文".repeat(3000), "utf8");
      const trimmed = await readWorkspaceProjectRules(dir);
      assert.ok(trimmed);
      assert.equal(trimmed.truncated, true);
      assert.ok(trimmed.content.length <= 8000);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("持久化桌面端原生偏好并校验快捷键白名单", async () => {
    const dir = await mkdtemp(join(tmpdir(), "eap-state-"));
    try {
      const defaults = await loadDesktopState(dir);
      assert.equal(defaults.closeToTray, true);
      assert.equal(defaults.globalShortcutEnabled, true);
      assert.equal(defaults.globalShortcut, "Alt+Space");
      assert.equal(defaults.notificationsEnabled, true);
      assert.equal(defaults.alwaysOnTop, false);
      assert.equal(defaults.theme, "light");

      const sanitized = normalizeDesktopPreferences({
        closeToTray: false,
        globalShortcut: "Invalid+Key",
        alwaysOnTop: true,
        theme: "dark",
      });
      assert.equal(sanitized.closeToTray, false);
      assert.equal(sanitized.globalShortcut, "Alt+Space");
      assert.equal(sanitized.alwaysOnTop, true);
      assert.equal(sanitized.theme, "dark");

      await saveDesktopState(dir, {
        ...defaults,
        closeToTray: false,
        globalShortcut: ALLOWED_GLOBAL_SHORTCUTS[1],
        alwaysOnTop: true,
        notificationsEnabled: false,
        theme: "dark",
      });
      const reloaded = await loadDesktopState(dir);
      assert.equal(reloaded.closeToTray, false);
      assert.equal(reloaded.globalShortcut, ALLOWED_GLOBAL_SHORTCUTS[1]);
      assert.equal(reloaded.alwaysOnTop, true);
      assert.equal(reloaded.notificationsEnabled, false);
      assert.equal(reloaded.theme, "dark");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
