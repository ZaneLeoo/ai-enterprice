import { expect, test, type APIResponse } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { components } from "@eap/contracts";

type Draft = components["schemas"]["KnowledgeDraftView"];
type Model = components["schemas"]["ModelView"];
const credentialFile = process.env.EAP_STRUCTURED_CREDENTIALS;
const credentials = credentialFile
  ? (JSON.parse(readFileSync(credentialFile, "utf8")) as { username: string; password: string })
  : null;
const admin = "http://127.0.0.1:5173/api/v1/admin";

async function body<T>(
  response: Pick<APIResponse, "status" | "text" | "json">,
  status = 200,
): Promise<T> {
  expect(response.status(), (await response.text()).slice(0, 400)).toBe(status);
  return response.json() as Promise<T>;
}

test("图片知识流程：视觉描述、原图预览、编辑分段、发布召回与资产快照", async ({
  page,
  playwright,
}, testInfo) => {
  test.skip(!credentials || !process.env.EAP_RAG_MANUAL, "需要独立真实模型服务和含图 PDF");
  test.setTimeout(20 * 60_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("http://127.0.0.1:5173");
  await page.getByLabel("管理员账号").fill(credentials!.username);
  await page.getByLabel("密码", { exact: true }).fill(credentials!.password);
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await page.getByRole("tab", { name: "知识库", exact: true }).click();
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
        enabled: true,
        config: { ...vision.config, timeout_seconds: 120 },
      },
    }),
  );
  const config = {
    name: `图片知识首版验收 ${Date.now()}`,
    analysis_model_id: analysis.id,
    vision_model_id: vision.id,
    embedding_model_id: embedding.id,
    retrieval_config: { search_method: "semantic", top_k: 10, score_threshold_enabled: false },
  };
  const base = await body<{ id: string }>(
    await client.post(`${admin}/knowledge-bases`, { data: config }),
    201,
  );
  const basePath = `${admin}/knowledge-bases/${base.id}`;
  await page.getByRole("button", { name: /刷新$/ }).first().click();
  await page.getByRole("button", { name: `打开 ${config.name}`, exact: true }).click();
  await page.getByRole("button", { name: "添加文件", exact: true }).click();
  await expect(page.getByLabel("图片描述模型", { exact: true })).toContainText(
    vision.config.model_name,
  );
  await page.locator('input[type="file"]').setInputFiles(process.env.EAP_RAG_MANUAL!);
  await page.getByLabel("文档标题", { exact: true }).fill("图文维修手册");
  await page.getByRole("button", { name: /下一步/ }).click();
  await page.getByRole("tab", { name: /^图片 \(/ }).waitFor({ timeout: 600_000 });
  await page.getByRole("tab", { name: /^图片 \(/ }).click();
  const description = page.getByLabel("图片 1 描述", { exact: true });
  await expect(description).toBeVisible();
  const generated = await description.inputValue();
  expect(generated.length).toBeGreaterThan(20);
  const image = page.locator(".eap-knowledge-image img").first();
  await expect
    .poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  await image.click();
  await expect(page.locator(".ant-image-preview-img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".ant-image-preview-img")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("image-descriptions.png"), fullPage: true });
  const edited = generated + "\n人工核对标记 IMAGE-REVIEW-117，阀门 [A] 与 B & C，路径 C:\\pump。";
  await description.fill(edited);
  await page.getByRole("button", { name: "保存并重新分段", exact: true }).click();
  await expect(description).toHaveValue(edited);
  await page.getByRole("tab", { name: /解析文档/ }).click();
  await expect(page.getByLabel("Markdown 文档", { exact: true })).toHaveValue(/IMAGE-REVIEW-117/);
  await expect(page.locator(".eap-markdown-preview img").first()).toBeVisible();
  await page.getByRole("tab", { name: "分段预览", exact: true }).click();
  await expect(page.getByText(/含图片/).first()).toBeVisible();
  const documents = await body<{ id: string }[]>(await client.get(`${basePath}/documents`));
  const documentPath = `${basePath}/documents/${documents[0]!.id}`;
  const draft = await body<Draft>(await client.get(`${documentPath}/draft`));
  expect(draft.parsed.assets?.length).toBeGreaterThan(0);
  expect(draft.parsed.warnings).toEqual([]);
  expect(draft.parsed.elements?.find((element) => element.kind === "image")?.content).toBe(edited);
  expect(
    draft.chunks.some(
      (chunk) => chunk.content.includes("IMAGE-REVIEW-117") && chunk.asset_ids?.length,
    ),
  ).toBe(true);
  const firstAsset = draft.parsed.assets![0]!;
  const firstAssetPath = `${documentPath}/versions/1/assets/${firstAsset.id}`;
  const originalResponse = await client.get(firstAssetPath);
  const originalImage = await originalResponse.body();
  const originalEtag = originalResponse.headers()["etag"];
  const anonymous = await playwright.request.newContext();
  expect((await anonymous.get(firstAssetPath)).status()).toBe(401);
  await anonymous.dispose();
  await page.getByRole("button", { name: "发布入库", exact: true }).click();
  await expect(page.getByText("发布入库完成", { exact: true })).toBeVisible({ timeout: 600_000 });
  await page.getByRole("button", { name: /前往文档/ }).click();
  const row = page.getByRole("row").filter({ hasText: "图文维修手册" });
  await row.getByRole("button", { name: "查看切片", exact: true }).click();
  await expect(page.locator(".eap-knowledge-image img").first()).toBeVisible();
  await page.getByRole("button", { name: "返回文档列表", exact: true }).click();
  await page.getByRole("button", { name: "召回测试", exact: true }).click();
  await page.getByLabel("问题", { exact: true }).fill("红色急停按钮在触摸屏的哪一侧");
  const searchResponse = page.waitForResponse(
    (response) => response.url() === `${basePath}/search` && response.request().method() === "POST",
  );
  await page.getByRole("button", { name: /^检\s*索$/ }).click();
  const result = await body<{ sources: { asset_urls: string[] }[] }>(await searchResponse);
  const imageHitIndex = result.sources.findIndex((source) => source.asset_urls.length > 0);
  expect(imageHitIndex).toBeGreaterThanOrEqual(0);
  await page.getByRole("button", { name: /打开/ }).nth(imageHitIndex).click();
  await expect(page.getByRole("dialog", { name: "段落详情" }).locator("img").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("image-retrieval.png"), fullPage: true });
  await page.keyboard.press("Escape");
  const hits = await body<{ sources: { content: string; asset_urls: string[] }[] }>(
    await client.post(`${basePath}/search`, {
      data: { query: "红色急停按钮在触摸屏的哪一侧", top_k: 10 },
    }),
  );
  expect(hits.sources.some((source) => source.asset_urls.length)).toBe(true);
  console.log("PASS 真实视觉描述、编辑原文、图片预览与放大、发布和语义召回");

  // Reparse the same source version without vision. Active evidence keeps its original asset snapshot.
  await body(await client.put(basePath, { data: { ...config, vision_model_id: null } }));
  const published = await body<Draft>(await client.get(`${documentPath}/draft`));
  await body(
    await client.post(`${documentPath}/prepare`, {
      data: { expected_revision: published.revision, max_chunk_chars: 800 },
    }),
    202,
  );
  await expect
    .poll(
      async () => {
        const current = await body<Draft>(await client.get(`${documentPath}/draft`));
        expect(current.status, current.error_message ?? "").not.toBe("failed");
        return current.status;
      },
      { timeout: 600_000, intervals: [2000] },
    )
    .toBe("ready");
  const reparsed = await body<Draft>(await client.get(`${documentPath}/draft`));
  expect(reparsed.parsed.warnings?.length).toBeGreaterThan(0);
  expect(reparsed.parsed.assets![0]!.storage_key).not.toBe(firstAsset.storage_key);
  const frozenImage = await client.get(firstAssetPath + "?published=true");
  expect(await frozenImage.body()).toEqual(originalImage);
  expect(frozenImage.headers()["etag"]).toBe(originalEtag);
  expect((await client.get(firstAssetPath)).headers()["etag"]).not.toBe(originalEtag);
  const activeHits = await body<{ sources: { content: string }[] }>(
    await client.post(`${basePath}/search`, {
      data: { query: "IMAGE-REVIEW-117", search_method: "full_text" },
    }),
  );
  expect(activeHits.sources.some((source) => source.content.includes("IMAGE-REVIEW-117"))).toBe(
    true,
  );
  expect(errors).toEqual([]);
  console.log("PASS 未配置视觉模型仍可解析、草稿与发布资产隔离");
});
