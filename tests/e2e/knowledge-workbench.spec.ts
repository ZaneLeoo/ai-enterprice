import { expect, test } from "@playwright/test";
import type { components } from "@eap/contracts";
import { DEFAULT_CHUNKING_CONFIG } from "../../apps/admin/src/knowledgeConfig";

test("知识工作台展示实际任务阶段，并可重试当前草稿", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const base = {
    id: "maintenance",
    name: "设备保养知识库",
    enabled: true,
    indexing_technique: "high_quality",
    chunking_config: DEFAULT_CHUNKING_CONFIG,
  };
  const basePath = `/knowledge-bases/${base.id}`;
  const documentPath = `${basePath}/documents/manual`;
  const document = {
    id: "manual",
    title: "设备手册",
    status: "ready",
    original_filename: "manual.pdf",
    current_version: 2,
    draft_status: "failed",
    index_status: "succeeded",
  };
  const draft: components["schemas"]["KnowledgeDraftView"] = {
    document_id: "manual",
    document_version: 2,
    published_version: 1,
    active_version: 1,
    revision: 1,
    status: "failed",
    job: { kind: "prepare", status: "failed" },
    original_filename: "manual.pdf",
    media_type: "application/pdf",
    max_chunk_chars: DEFAULT_CHUNKING_CONFIG.max_chunk_chars,
    error_message: "文档解析超时",
    parsed: { chunking_config: DEFAULT_CHUNKING_CONFIG },
    chunks: [],
  };
  let publishRequests = 0;
  let configWrites = 0;
  await page.route("**/api/v1/admin/**", async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const path = pathname.slice("/api/v1/admin".length);
    if (path === "/session")
      return route.fulfill({ json: { configured: true, username: "admin" } });
    if (path === "/identity/organization")
      return route.fulfill({ json: { id: "org", name: "组织" } });
    if (path === "/knowledge-bases") {
      const paged = searchParams.has("page");
      return route.fulfill({
        json: paged ? { items: [base], total: 1, page: 1, page_size: 12 } : [base],
      });
    }
    if (path === basePath) {
      if (route.request().method() === "PUT") configWrites++;
      return route.fulfill({ json: base });
    }
    if (path === `${basePath}/documents`) return route.fulfill({ json: [document] });
    if (path === `${documentPath}/draft`) return route.fulfill({ json: draft });
    if (path === `${documentPath}/prepare`) {
      draft.status = "queued";
      draft.job = { kind: "prepare", status: "queued" };
      draft.error_message = null;
      return route.fulfill({ status: 202, json: { job_id: "parse" } });
    }
    if (path === `${documentPath}/publish`) {
      publishRequests++;
      draft.status = "publishing";
      draft.job = { kind: "publish", status: "running" };
      draft.error_message = null;
      return route.fulfill({ status: 202, json: { job_id: `publish-${publishRequests}` } });
    }
    if (path === `${basePath}/search`) {
      return route.fulfill({
        json: {
          sources: [
            {
              citation_id: "rerank",
              document_title: document.title,
              document_version: 2,
              content: "精排召回片段",
              score: 0.92,
              ranking: "rerank",
            },
            {
              citation_id: "similarity",
              document_title: document.title,
              document_version: 2,
              content: "相似度召回片段",
              score: 0.75,
              ranking: "similarity",
            },
          ],
          no_answer: false,
        },
      });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto("http://127.0.0.1:5173");
  await page.getByRole("tab", { name: "知识库", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${base.name}`, exact: true }).click();
  await page.getByRole("button", { name: "编辑文档", exact: true }).click();
  await expect(page.getByText("上一发布版（v1）仍可用")).toBeVisible();
  await expect(page.getByText("文档解析超时")).toBeVisible();
  await page.getByRole("button", { name: "重试解析" }).click();
  await expect(page.getByText("等待解析", { exact: true })).toBeVisible();
  draft.status = "processing";
  draft.job = { kind: "prepare", status: "running" };
  await expect(page.getByText("正在解析文档", { exact: true })).toBeVisible();
  draft.job.images = { completed: 1, total: 4 };
  await expect(page.getByText("正在生成图片描述（已处理 1/4 张）")).toBeVisible();

  draft.chunks = [{ id: "c-1", content: "保养周期为每周。", enabled: true }];
  draft.status = "ready";
  draft.job = { kind: "prepare", status: "succeeded" };
  await page.getByRole("button", { name: "发布入库", exact: true }).click();
  await expect(page.getByText("正在索引", { exact: true })).toBeVisible();
  draft.status = "failed";
  draft.job = { kind: "publish", status: "failed" };
  draft.error_message = "模型调用超时";
  await expect(page.getByText("模型调用超时")).toBeVisible();
  await expect(page.getByText("上一发布版（v1）仍可用")).toBeVisible();
  await page.getByRole("button", { name: "重试发布" }).click();
  await expect(page.getByText("正在索引", { exact: true })).toBeVisible();
  expect(publishRequests).toBe(2);
  expect(configWrites).toBe(2);
  draft.status = "published";
  draft.job = { kind: "publish", status: "succeeded" };
  draft.active_version = 2;
  await expect(page.getByText("已索引 1 个分段")).toBeVisible();
  await expect(page.getByText("上一发布版（v1）仍可用")).toHaveCount(0);

  await page.getByRole("button", { name: "前往文档" }).click();
  await page.getByRole("button", { name: "召回测试", exact: true }).click();
  await page.getByLabel("问题", { exact: true }).fill("多久保养？");
  await page.getByRole("button", { name: /^检\s*索$/ }).click();
  await expect(page.getByText("SCORE", { exact: true })).toHaveCount(2);
  await expect(page.getByText("0.92", { exact: true })).toBeVisible();
  await expect(page.getByText("0.75", { exact: true })).toBeVisible();
  await expect(page.getByText(/召回排名|引擎排序/)).toHaveCount(0);
});
