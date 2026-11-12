"use client";

// Read-only receipt adapted from https://r.assistant-ui.com/elements-elicitation-form.json.
// The interactive form lives in the thread footer's QuestionFlow.
import type { ComponentProps } from "react";
import { Collapsible } from "radix-ui";
import { CheckIcon, ChevronDownIcon, MessageCircleQuestionIcon, XIcon } from "lucide-react";
import { Button } from "../../ui/button";
import { cn } from "@/lib/utils";

export type ElicitationState = "request" | "accepted" | "declined" | "inactive";

export interface ElicitationField {
  name: string;
  label: string;
  description: string;
  value: string;
}

export function ElicitationForm({
  fields,
  state,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  fields: readonly ElicitationField[];
  state: ElicitationState;
}) {
  const statusLabel =
    state === "accepted"
      ? "已回答"
      : state === "declined"
        ? "提问已取消"
        : state === "inactive"
          ? "提问已失效"
          : "等待补充信息 · 请在下方回答";
  const Icon =
    state === "accepted" ? CheckIcon : state === "request" ? MessageCircleQuestionIcon : XIcon;
  const hasAnswers = fields.some((item) => item.value);
  const summary = (
    <>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      <span>{statusLabel}</span>
      {hasAnswers && <span>· {fields.filter((item) => item.value).length} 项回答</span>}
    </>
  );

  return (
    <Collapsible.Root
      {...props}
      data-slot="elicitation-form"
      data-state={state}
      className={cn("text-muted-foreground flex min-w-0 flex-col gap-2 text-xs", className)}
    >
      {hasAnswers ? (
        <Collapsible.Trigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto w-fit max-w-full justify-start gap-1.5 px-1 py-1 text-xs font-normal whitespace-normal"
            aria-label="查看已提交的回答"
          >
            {summary}
            <ChevronDownIcon aria-hidden="true" className="size-3.5" />
          </Button>
        </Collapsible.Trigger>
      ) : (
        <p role="status" className="flex items-center gap-1.5 py-1">
          {summary}
        </p>
      )}
      <Collapsible.Content className="flex flex-col gap-3 pl-5">
        {fields
          .filter((item) => item.value)
          .map((item) => (
            <div key={item.name} className="flex min-w-0 flex-col gap-0.5">
              <p>{item.description}</p>
              <p className="text-foreground text-sm whitespace-pre-wrap break-words">
                {item.value}
              </p>
            </div>
          ))}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
