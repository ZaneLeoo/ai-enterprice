import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeneratedArtifact } from "../../../api";
import { ArtifactPreview } from "./artifact-preview";

const OFFICE_ARTIFACT: GeneratedArtifact = {
  id: "11111111-1111-4111-8111-111111111111",
  filename: "采购分析报告.docx",
  mime_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  bytes: 16384,
  version: 1,
  download_url: "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/download",
  pdf_download_url: "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/download-pdf",
  preview_url: "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/preview",
  thumbnail_url: "/api/v1/artifacts/11111111-1111-4111-8111-111111111111/thumbnail",
  source: "artifact",
};

describe("ArtifactPreview PDF download", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: { location: { origin: "https://eap.test" } },
      configurable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
    });
  });

  it("renders a PDF download link for generated office artifacts", () => {
    const html = renderToStaticMarkup(
      <ArtifactPreview artifact={OFFICE_ARTIFACT} onClose={vi.fn()} onPosition={vi.fn()} />,
    );

    expect(html).toContain("下载 PDF");
    expect(html).toContain(
      `href="https://eap.test/api/v1/artifacts/${OFFICE_ARTIFACT.id}/download-pdf"`,
    );
    expect(html).toContain('download="采购分析报告.pdf"');
    expect(html).toContain("下载原文件");
    expect(html).toContain(
      `href="https://eap.test/api/v1/artifacts/${OFFICE_ARTIFACT.id}/download"`,
    );
  });

  it("falls back to derived download-pdf path when pdf_download_url is omitted on office artifacts", () => {
    const { source: _omitted, ...officeBase } = OFFICE_ARTIFACT;
    void _omitted;
    const legacyArtifact: GeneratedArtifact = {
      ...officeBase,
      id: "22222222-2222-4222-8222-222222222222",
      filename: "季度预算汇总.xlsx",
      mime_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      pdf_download_url: null,
    };

    const html = renderToStaticMarkup(
      <ArtifactPreview artifact={legacyArtifact} onClose={vi.fn()} onPosition={vi.fn()} />,
    );

    expect(html).toContain("下载 PDF");
    expect(html).toContain(
      `href="https://eap.test/api/v1/artifacts/${legacyArtifact.id}/download-pdf"`,
    );
    expect(html).toContain('download="季度预算汇总.pdf"');
  });

  it("does not render PDF download for uploaded attachments or sandbox files", () => {
    const attachment: GeneratedArtifact = {
      ...OFFICE_ARTIFACT,
      id: "33333333-3333-4333-8333-333333333333",
      filename: "供应商报价单.xlsx",
      source: "attachment",
    };
    const sandboxFile: GeneratedArtifact = {
      ...OFFICE_ARTIFACT,
      id: "44444444-4444-4444-8444-444444444444",
      filename: "chart.png",
      mime_type: "image/png",
      source: "sandbox",
    };

    const attachmentHtml = renderToStaticMarkup(
      <ArtifactPreview artifact={attachment} onClose={vi.fn()} onPosition={vi.fn()} />,
    );
    expect(attachmentHtml).not.toContain("下载 PDF");
    expect(attachmentHtml).not.toContain("/download-pdf");
    expect(attachmentHtml).toContain(
      `href="https://eap.test/api/v1/attachments/${attachment.id}/download"`,
    );

    const sandboxHtml = renderToStaticMarkup(
      <ArtifactPreview artifact={sandboxFile} onClose={vi.fn()} onPosition={vi.fn()} />,
    );
    expect(sandboxHtml).not.toContain("下载 PDF");
    expect(sandboxHtml).not.toContain("/download-pdf");
    expect(sandboxHtml).toContain(
      `href="https://eap.test/api/v1/sandbox/files/${sandboxFile.id}/download"`,
    );
  });
});
