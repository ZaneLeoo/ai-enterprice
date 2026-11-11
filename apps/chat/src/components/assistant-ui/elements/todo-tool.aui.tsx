"use client";

import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { z } from "zod";
import { TodoList, type TodoStatus } from "./todo-list";
import { ToolFallback } from "./tool-fallback.aui";

const todosSchema = z.object({
  todos: z
    .array(
      z.object({
        content: z.string().trim().min(1).max(300),
        status: z.enum(["pending", "in_progress", "completed"]),
      }),
    )
    .max(30)
    .refine((todos) => todos.filter((item) => item.status === "in_progress").length <= 1),
});
const statuses = { pending: "pending", in_progress: "active", completed: "done" } satisfies Record<
  string,
  TodoStatus
>;

const TodoToolRenderer: ToolCallMessagePartComponent<Record<string, unknown>, unknown> = (part) => {
  if (part.isError || part.result === undefined) return <ToolFallback {...part} />;
  let result: unknown = part.result;
  if (typeof result === "string") {
    try {
      result = JSON.parse(result) as unknown;
    } catch {
      return <ToolFallback {...part} />;
    }
  }
  const parsed = todosSchema.safeParse(result);
  if (!parsed.success) return <ToolFallback {...part} />;
  return (
    <TodoList
      title="任务清单"
      description="助手根据执行情况更新的任务计划"
      items={parsed.data.todos.map((item, index) => ({
        id: `${part.toolCallId}:${index}`,
        text: item.content,
        status: statuses[item.status],
      }))}
    />
  );
};

export const TodoToolUI = makeAssistantToolUI({
  toolName: "write_todos",
  render: TodoToolRenderer,
});
