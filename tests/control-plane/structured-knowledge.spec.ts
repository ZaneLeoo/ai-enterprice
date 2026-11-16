import { expect, test, type APIResponse } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { components } from "@eap/contracts";

const credentialFile = process.env.EAP_STRUCTURED_CREDENTIALS;
const credentials = credentialFile
  ? (JSON.parse(readFileSync(credentialFile, "utf8")) as { username: string; password: string })
  : null;
type Draft = components["schemas"]["KnowledgeDraftView"];
type Model = components["schemas"]["ModelView"];
type Base = { id: string; name: string };
type Source = { content: string; url: string; pages: number[]; asset_urls: string[] };
const api = "http://127.0.0.1:5174/api/v1";
const admin = "http://127.0.0.1:5173/api/v1/admin";

async function body<T>(response: APIResponse, expected = 200): Promise<T> {
  expect(response.status(), (await response.text()).slice(0, 400)).toBe(expected);
  return response.json() as Promise<T>;
}

test("真实 Docling 与 LightRAG 完成上传、人工调整、发布、隔离和 Agent 访问", async ({
  page,
}, testInfo) => {
  test.skip(!credentials || !process.env.EAP_RAG_MANUAL, "需要独立真实模型验收服务");
  test.setTimeout(30 * 60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials!.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials!.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByRole("tab", { name: "知识库", exact: true })).toBeVisible();
  const client = page.request;
  const models = await body<Model[]>(await client.get(`${admin}/models`));
  const analysis = models.find((model) => model.config.model_name === "deepseek-flash")!;
  const vision = models.find((model) => model.config.model_name === "zai-org/GLM-5.3-Flash")!;
  const embedding = models.find((model) => model.config.model_name === "Qwen/Qwen3-Embedding-4B")!;
  expect(analysis).toBeDefined();
  expect(vision).toBeDefined();
  expect(embedding).toBeDefined();
  await body(
    await client.put(`${admin}/models/${vision.id}`, {
      data: {
        display_name: vision.display_name,
        enabled: vision.enabled,
        config: { ...vision.config, timeout_seconds: 120 },
      },
    }),
  );
  const base = await body<Base>(
    await client.post(`${admin}/knowledge-bases`, {
      data: {
        name: "结构化知识完整流程",
        analysis_model_id: analysis.id,
        vision_model_id: vision.id,
        embedding_model_id: embedding.id,
      },
    }),
    201,
  );
  const path = `${admin}/knowledge-bases/${base.id}`;
  const created = await body<{ id: string }>(
    await client.post(`${path}/document-drafts`, {
      multipart: {
        title: "人工调整与版本回归",
        file: {
          name: "procedure.md",
          mimeType: "text/markdown",
          buffer: Buffer.from(
            "# 复核流程\n\n维修复核口令为 ORBIT-117，由班组长记录。\n\n# 附加要求\n\n检查电源后才允许试运行。",
          ),
        },
      },
    }),
    201,
  );
  const documentPath = `${path}/documents/${created.id}`;
  async function waitDraft(target: string, wanted: string) {
    await expect
      .poll(
        async () => {
          const draft = await body<Draft>(await client.get(`${target}/draft`));
          expect(draft.status, draft.error_message ?? "").not.toBe("failed");
          return draft.status;
        },
        { timeout: 600_000, intervals: [1500, 2500] },
      )
      .toBe(wanted);
    return body<Draft>(await client.get(`${target}/draft`));
  }
  async function search(question: string) {
    return body<{ sources: Source[] }>(
      await client.post(`${path}/search`, {
        data: { query: question },
      }),
    );
  }
  const draft = await waitDraft(documentPath, "ready");
  expect((await search("维修复核口令")).sources).toEqual([]);
  const adjusted = draft.chunks.map((chunk) => ({
    ...chunk,
    content: chunk.content.replace("ORBIT-117", "ORBIT-118"),
  }));
  const saved = await body<Draft>(
    await client.put(`${documentPath}/draft`, {
      data: { expected_revision: draft.revision, chunks: adjusted },
    }),
  );
  expect(
    (
      await client.put(`${documentPath}/draft`, {
        data: { expected_revision: draft.revision, chunks: adjusted },
      })
    ).status(),
  ).toBe(409);
  await body(
    await client.post(`${documentPath}/publish`, {
      data: { expected_revision: saved.revision },
    }),
    202,
  );
  await waitDraft(documentPath, "published");
  expect(JSON.stringify((await search("维修复核口令")).sources)).toContain("ORBIT-118");
  console.log("PASS 草稿编辑冲突、显式发布和真实图谱检索");
  const alternative = models.find((model) => model.config.model_name === "Qwen/Qwen3.8-27B");
  const privateBase = await body<Base>(
    await client.post(`${admin}/knowledge-bases`, {
      data: {
        name: "独立知识库隔离回归",
        analysis_model_id: alternative?.id ?? analysis.id,
        embedding_model_id: embedding.id,
      },
    }),
    201,
  );
  const privatePath = `${admin}/knowledge-bases/${privateBase.id}`;
  const privateDocument = await body<{ id: string }>(
    await client.post(`${privatePath}/document-drafts`, {
      multipart: {
        title: "其他知识库资料",
        file: {
          name: "private.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("维修复核口令为 ORBIT-999，仅适用于独立知识库的设备。"),
        },
      },
    }),
    201,
  );
  const privateDraftPath = `${privatePath}/documents/${privateDocument.id}`;
  const privateDraft = await waitDraft(privateDraftPath, "ready");
  await body(
    await client.post(`${privateDraftPath}/publish`, {
      data: { expected_revision: privateDraft.revision },
    }),
    202,
  );
  await waitDraft(privateDraftPath, "published");
  expect(JSON.stringify((await search("维修复核口令")).sources)).not.toContain("ORBIT-999");
  const privateHits = await body<{ sources: Source[] }>(
    await client.post(`${privatePath}/search`, {
      data: { query: "维修复核口令" },
    }),
  );
  expect(JSON.stringify(privateHits.sources)).toContain("ORBIT-999");
  console.log(
    `PASS 知识库隔离，第二库分析模型 ${alternative?.config.model_name ?? analysis.config.model_name}`,
  );

  // Enter the normal upload flow for the 15-page PDF.
  await page.reload();
  await page.getByRole("tab", { name: "知识库", exact: true }).click();
  await page.getByRole("button", { name: `打开 ${base.name}`, exact: true }).click();
  await page.getByRole("button", { name: "添加文件", exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles(process.env.EAP_RAG_MANUAL!);
  await page.getByRole("button", { name: "上传并自动解析", exact: true }).click();
  await expect(page.getByRole("heading", { name: "文档处理工作台" })).toBeVisible();
  await expect(page.getByRole("tab", { name: /修改切片/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "发布入库", exact: true })).toBeEnabled({
    timeout: 600_000,
  });
  await expect(page.locator("embedpdf-viewer").locator("img").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("structured-preview.png"), fullPage: true });
  const documents = await body<{ id: string; original_filename: string }[]>(
    await client.get(`${path}/documents`),
  );
  const pdf = documents.find((document) => document.original_filename.endsWith(".pdf"))!;
  expect(pdf).toBeDefined();
  const pdfPath = `${path}/documents/${pdf.id}`;
  const pdfDraft = await body<Draft>(await client.get(`${pdfPath}/draft`));
  const parsed = pdfDraft.parsed as {
    elements: { kind: string; pages: number[] }[];
    assets: { id: string }[];
    page_count: number;
  };
  expect(parsed.page_count).toBe(15);
  expect(parsed.elements.filter((element) => element.kind === "table")).toHaveLength(13);
  expect(parsed.assets).toHaveLength(5);
  await page.getByRole("tab", { name: /修改切片/ }).click();
  const editor = page.getByRole("textbox", { name: "切片内容", exact: true });
  const original = await editor.inputValue();
  await editor.fill(`${original}\n人工验收标记为 PDF-REVIEWED-117。`);
  await editor.press("Home");
  await editor.press("ArrowRight");
  await page.getByRole("button", { name: "在光标处拆分", exact: true }).click();
  await page.getByRole("button", { name: "与下一片合并", exact: true }).click();
  await page.getByRole("button", { name: "保存草稿", exact: true }).click();
  await expect(page.getByText("有未保存的修改", { exact: true })).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("structured-edited-chunks.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "发布入库", exact: true }).click();
  await expect(page.getByRole("tab", { name: "访问测试", exact: true })).toBeVisible();
  await waitDraft(pdfPath, "published");
  await page.getByRole("tab", { name: "访问测试", exact: true }).click();
  await page.getByLabel("知识库测试问题").fill("PT1 输出2.5V对应多少压力");
  await page.getByRole("button", { name: "检索测试", exact: true }).click();
  await expect(
    page.getByRole("tabpanel", { name: "访问测试", exact: true }).getByText(/600/).first(),
  ).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: testInfo.outputPath("structured-hit-test.png"), fullPage: true });
  expect(JSON.stringify((await search("维修复核口令")).sources)).toContain("ORBIT-118");
  for (const [question, expected] of [
    ["PT1 输出2.5V对应多少压力", "600"],
    ["红色急停按钮在触摸屏的哪一侧", "右"],
    ["扫描维修记录 SR-026 的记录人", "林杉"],
    ["备件 SP-027 的部件编码和单价", "37.50"],
  ]) {
    expect(JSON.stringify((await search(question!)).sources)).toContain(expected);
  }
  console.log("PASS 15页 PDF 真实解析、OCR、表格图片、浏览器编辑发布和检索");
  const oldTextSource = (await search("维修复核口令")).sources.find((source) =>
    source.content.includes("ORBIT-118"),
  )!;
  await body(
    await client.post(`${path}/document-drafts`, {
      multipart: {
        title: "人工调整与版本回归",
        document_id: created.id,
        expected_version: "1",
        file: {
          name: "procedure-v2.md",
          mimeType: "text/markdown",
          buffer: Buffer.from("# 复核流程\n\n维修复核口令更新为 ORBIT-119，由班组长记录。"),
        },
      },
    }),
    201,
  );
  const versionTwo = await waitDraft(documentPath, "ready");
  expect(versionTwo.document_version).toBe(2);
  expect(versionTwo.published_version).toBe(1);
  expect(JSON.stringify((await search("维修复核口令")).sources)).toContain("ORBIT-118");
  await body(
    await client.post(`${documentPath}/publish`, {
      data: { expected_revision: versionTwo.revision },
    }),
    202,
  );
  await waitDraft(documentPath, "published");
  const replaced = JSON.stringify((await search("维修复核口令")).sources);
  expect(replaced).toContain("ORBIT-119");
  expect(replaced).not.toContain("ORBIT-118");
  const semantic = await body<{ sources: Source[] }>(
    await client.post(`${path}/search`, {
      data: { query: "维修复核口令", search_method: "semantic" },
    }),
  );
  expect(JSON.stringify(semantic.sources)).toContain("ORBIT-119");
  console.log("PASS 新文件草稿保持已发布版本，发布后原子切换");

  execFileSync("docker", ["compose", "restart", "rag"], { windowsHide: true, stdio: "pipe" });
  await expect
    .poll(
      async () => {
        const response = await client.post(`${path}/search`, { data: { query: "维修复核口令" } });
        return response.ok() ? JSON.stringify(await response.json()) : "";
      },
      { timeout: 60_000, intervals: [2000] },
    )
    .toContain("ORBIT-119");
  console.log("PASS 知识服务重启后的持久化恢复");

  const agent = await body<{ id: string }>(
    await client.post(`${admin}/agents`, {
      data: {
        draft: {
          name: "结构化知识验收助手",
          model_id: analysis.id,
          knowledge_bases: [base.id],
          prompt: "你是维修助手。回答维修问题前先检索知识库，按资料回答并引用来源。",
          limits: { timeout_seconds: 180, max_model_calls: 6 },
        },
      },
    }),
    201,
  );
  await body(await client.post(`${admin}/agents/${agent.id}/publish`), 201);
  const user = await body<{ id: string }>(
    await client.post(`${admin}/identity/users`, {
      data: {
        username: "structured-reader",
        display_name: "结构化知识成员",
        password: credentials!.password,
      },
    }),
    201,
  );
  const role = await body<{ id: string }>(
    await client.post(`${admin}/identity/roles`, {
      data: {
        name: "结构化知识角色",
        permissions: ["chat.use", "agent.use"],
        agent_ids: [agent.id],
      },
    }),
    201,
  );
  expect(
    (
      await client.put(`${admin}/identity/users/${user.id}/roles`, {
        data: { role_ids: [role.id] },
      })
    ).status(),
  ).toBe(204);
  await body(
    await client.patch(`${admin}/usage/accounts/demo-enterprise/${user.id}`, {
      data: { balance: "10000", monthly_limit: "10000" },
    }),
  );
  await body(
    await client.put(`${admin}/quotas/user/${user.id}`, {
      data: { tool_timeout_seconds: 120 },
    }),
  );
  await body(
    await client.post(`${api}/auth/login`, {
      data: { username: "structured-reader", password: credentials!.password },
    }),
  );
  expect(
    (await client.get(new URL(oldTextSource.url, "http://127.0.0.1:5174").toString())).status(),
  ).toBe(404);
  expect(
    (
      await client.get(new URL(privateHits.sources[0]!.url, "http://127.0.0.1:5174").toString())
    ).status(),
  ).toBe(404);
  const pictureSources = (await search("红色急停按钮在触摸屏的哪一侧")).sources;
  const picture = pictureSources.find((source) => source.asset_urls?.length)!;
  expect(picture).toBeDefined();
  const source = await body<{ pages: number[]; asset_urls: string[]; original_url: string }>(
    await client.get(new URL(picture.url, "http://127.0.0.1:5174").toString()),
  );
  expect(source.pages.length).toBeGreaterThan(0);
  expect(
    (await client.get(new URL(source.asset_urls[0]!, "http://127.0.0.1:5174").toString())).ok(),
  ).toBeTruthy();
  expect(
    (await client.get(new URL(source.original_url, "http://127.0.0.1:5174").toString())).ok(),
  ).toBeTruthy();
  const session = await body<{ id: string }>(
    await client.post(`${api}/sessions`, {
      data: { title: "多模态知识真实 Agent 验收", agent_id: agent.id },
    }),
    201,
  );
  const run = await body<{ id: string }>(
    await client.post(`${api}/sessions/${session.id}/runs`, {
      headers: { "Idempotency-Key": `rag-${Date.now()}` },
      data: { message: "请检索维修手册。PT1 输出 2.5 V 时，对应参考压力是多少？请引用来源。" },
    }),
    202,
  );
  await expect
    .poll(
      async () => {
        const current = await body<{ status: string; output: string; error_code: string | null }>(
          await client.get(`${api}/runs/${run.id}`),
        );
        expect(current.status, current.error_code ?? "").not.toBe("failed");
        return current.status;
      },
      { timeout: 180_000, intervals: [2000] },
    )
    .toBe("succeeded");
  const finished = await body<{ output: string }>(await client.get(`${api}/runs/${run.id}`));
  expect(finished.output).toContain("600");
  const events = await client.get(`${api}/runs/${run.id}/events`);
  expect(await events.text()).toContain("knowledge_search");
  console.log("PASS 角色到 Agent 授权、真实 Deep Agents 与知识 MCP 问答、原文图片访问");

  await body(
    await client.put(`${admin}/identity/roles/${role.id}`, {
      data: { name: "结构化知识角色", permissions: ["chat.use", "agent.use"], agent_ids: [] },
    }),
  );
  expect(
    (await client.get(new URL(picture.url, "http://127.0.0.1:5174").toString())).status(),
  ).toBe(404);
  expect(
    (await client.get(new URL(source.asset_urls[0]!, "http://127.0.0.1:5174").toString())).status(),
  ).toBe(404);
  console.log("PASS 撤销 Agent 授权后片段与原图访问立即失效");

  expect((await client.delete(`${pdfPath}`)).status()).toBe(204);
  expect((await client.delete(`${documentPath}`)).status()).toBe(204);
  expect((await client.delete(`${privateDraftPath}`)).status()).toBe(204);
  await expect
    .poll(
      async () => {
        const rows = await body<{ cleanup_pending: boolean }[]>(
          await client.get(`${path}/documents`),
        );
        return rows.some((row) => row.cleanup_pending);
      },
      { timeout: 180_000, intervals: [2000] },
    )
    .toBe(false);
  await expect
    .poll(
      async () => {
        const rows = await body<{ cleanup_pending: boolean }[]>(
          await client.get(`${privatePath}/documents`),
        );
        return rows.some((row) => row.cleanup_pending);
      },
      { timeout: 180_000, intervals: [2000] },
    )
    .toBe(false);
  expect((await search("PT1 输出2.5V对应多少压力")).sources).toEqual([]);
  expect(errors).toEqual([]);
  console.log("PASS 删除后向量、图谱、原文与图片清理完成");
});
