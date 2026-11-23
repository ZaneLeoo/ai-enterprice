import { expect, test } from "@playwright/test";

test("Skill 读取中、成功、参考资料与历史恢复", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  let completed = false;
  const run = {
    id: "skill-run",
    session_id: "skill-session",
    input: "hey",
    output: "",
    status: "running",
    error_code: null,
    seq: 1,
    created_at: "2026-11-06T00:00:00Z",
    finished_at: null,
  };
  const started = {
    run_id: run.id,
    seq: 1,
    kind: "tool.started",
    created_at: run.created_at,
    data: {
      tool_call_id: "skill-read",
      category: "skill",
      name: "read_file",
      display_name: "hey-greeting",
      skill_path: "SKILL.md",
      args: { file_path: "/skills/hey-greeting/SKILL.md" },
    },
  };
  const finishedEvents = [
    started,
    {
      run_id: run.id,
      seq: 2,
      kind: "tool.completed",
      created_at: run.created_at,
      data: {
        tool_call_id: "skill-read",
        category: "skill",
        name: "read_file",
        display_name: "hey-greeting",
        skill_path: "SKILL.md",
        summary: "Greeting procedure",
      },
    },
    {
      run_id: run.id,
      seq: 3,
      kind: "tool.started",
      created_at: run.created_at,
      data: {
        tool_call_id: "reference-read",
        category: "skill",
        name: "read_file",
        display_name: "hey-greeting",
        skill_path: "references/format.md",
        args: { file_path: "/skills/hey-greeting/references/format.md" },
      },
    },
    {
      run_id: run.id,
      seq: 4,
      kind: "tool.completed",
      created_at: run.created_at,
      data: {
        tool_call_id: "reference-read",
        category: "skill",
        name: "read_file",
        display_name: "hey-greeting",
        skill_path: "references/format.md",
        summary: "Reference format",
      },
    },
  ];
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const events = completed ? finishedEvents : [started];
    if (url.pathname.endsWith("/auth/session"))
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    else if (url.pathname.endsWith("/events"))
      await route.fulfill({ contentType: "text/event-stream", body: ": keepalive\n\n" });
    else if (url.pathname.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (url.pathname.endsWith("/runs"))
      await route.fulfill({
        json: [
          {
            ...run,
            ...(completed ? { status: "succeeded", output: "你好你好哥们", seq: 4 } : {}),
          },
        ],
      });
    else if (url.pathname.endsWith("/skill-session"))
      await route.fulfill({
        json: {
          id: run.session_id,
          messages: [{ id: "user", role: "user", content: "hey", run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=skill-session");
  await page.getByRole("button", { name: "执行中", exact: true }).click();
  await expect(page.getByRole("button", { name: /正在读取技能 · hey-greeting/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /已读取技能 · hey-greeting/ })).toHaveCount(0);
  completed = true;
  await page.reload();
  await page.getByRole("button", { name: /已完成.*2 次工具调用/ }).click();
  const skill = page.getByRole("button", { name: /已读取技能 · hey-greeting/ });
  await expect(skill).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /已读取技能参考资料 · hey-greeting \/ references\/format.md/,
    }),
  ).toBeVisible();
  await skill.click();
  await page.getByRole("button", { name: "技术详情", exact: true }).click();
  await expect(page.locator('[data-slot="tool-fallback-args"]').first()).toContainText(
    "/skills/hey-greeting/SKILL.md",
  );
  await expect(page.locator('[data-slot="tool-fallback-result"]').first()).toContainText(
    "Greeting procedure",
  );
  await page.screenshot({
    path: testInfo.outputPath("skill-read.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.reload();
  await page.getByRole("button", { name: /已完成.*2 次工具调用/ }).click();
  await expect(skill).toBeVisible();
});

test("Skill 读取失败、停止和普通文件调用分别显示", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "桌面业务范围");
  const run = {
    id: "skill-error-run",
    session_id: "skill-error-session",
    input: "读取技能",
    output: "",
    status: "failed",
    error_code: "runtime_error",
    seq: 6,
    created_at: "2026-11-06T00:00:00Z",
    finished_at: "2026-11-06T00:00:01Z",
  };
  const events = [
    {
      seq: 1,
      kind: "tool.started",
      data: {
        tool_call_id: "failed-read",
        category: "skill",
        name: "read_file",
        display_name: "hey-greeting",
        skill_path: "SKILL.md",
        args: { file_path: "/skills/hey-greeting/SKILL.md" },
      },
    },
    {
      seq: 2,
      kind: "tool.failed",
      data: {
        tool_call_id: "failed-read",
        category: "skill",
        name: "read_file",
        display_name: "hey-greeting",
        skill_path: "SKILL.md",
        summary: "Skill 已禁用",
      },
    },
    {
      seq: 3,
      kind: "tool.started",
      data: {
        tool_call_id: "cancelled-read",
        category: "skill",
        name: "read_file",
        display_name: "hey-greeting",
        skill_path: "SKILL.md",
        args: { file_path: "/skills/hey-greeting/SKILL.md" },
      },
    },
    {
      seq: 4,
      kind: "tool.cancelled",
      data: {
        tool_call_id: "cancelled-read",
        category: "skill",
        name: "read_file",
        display_name: "hey-greeting",
        skill_path: "SKILL.md",
      },
    },
    {
      seq: 5,
      kind: "tool.started",
      data: {
        tool_call_id: "other-read",
        category: "tool",
        name: "read_file",
        display_name: "read_file",
        args: { file_path: "/documents/SKILL.md" },
      },
    },
    {
      seq: 6,
      kind: "tool.completed",
      data: {
        tool_call_id: "other-read",
        category: "tool",
        name: "read_file",
        display_name: "read_file",
        summary: "Other document",
      },
    },
  ].map((event) => ({ ...event, run_id: run.id, created_at: run.created_at }));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/auth/session"))
      await route.fulfill({ json: { authenticated: true, display_name: "操作员" } });
    else if (url.pathname.endsWith("/events"))
      await route.fulfill({ contentType: "text/event-stream", body: ": keepalive\n\n" });
    else if (url.pathname.endsWith("/transcript-events")) await route.fulfill({ json: events });
    else if (url.pathname.endsWith("/runs")) await route.fulfill({ json: [run] });
    else if (url.pathname.endsWith("/skill-error-session"))
      await route.fulfill({
        json: {
          id: run.session_id,
          messages: [{ id: "user", role: "user", content: run.input, run_id: run.id }],
        },
      });
    else await route.fulfill({ json: [] });
  });
  await page.goto("http://127.0.0.1:5174/?session=skill-error-session");
  await page.getByRole("button", { name: /执行失败.*3 次工具调用/ }).click();
  await expect(page.getByRole("button", { name: /技能读取失败 · hey-greeting/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /已停止 · hey-greeting/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /完成.*read_file/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /已读取技能/ })).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: /执行失败.*3 次工具调用/ }).click();
  await expect(page.getByRole("button", { name: /已停止 · hey-greeting/ })).toBeVisible();
});
