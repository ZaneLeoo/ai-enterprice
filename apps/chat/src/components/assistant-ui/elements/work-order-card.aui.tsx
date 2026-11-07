"use client";

import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { useState } from "react";
import { cn } from "../../../lib/utils";
import { field, mono } from "./surfaces";
import { SpecSheet, type SpecRow } from "./spec-sheet";
import { ToolFallback } from "./tool-fallback.aui";
import {
  hasWorkOrderCardComponent,
  parseWorkOrderCardResult,
  type WorkOrderCardData,
} from "./work-order-schema";

type WorkOrderArgs = { work_order_id?: string };
type ToolArtifact = {
  durationMs?: number;
  eapToolEvent?: string;
  category?: "tool" | "skill";
  displayName?: string;
  skillPath?: string;
};

function rowsFor(data: WorkOrderCardData): SpecRow[] {
  return [
    ...(data.product ? [{ label: "产品名称", value: data.product, emphasis: true }] : []),
    ...(data.quantity !== undefined && data.completed !== undefined
      ? [
          {
            label: "完成数量",
            value: `${data.completed} / ${data.quantity} 件（剩余 ${Math.max(0, data.quantity - data.completed)} 件）`,
            emphasis: true,
          },
        ]
      : []),
    ...(data.line ? [{ label: "生产产线", value: data.line }] : []),
    ...(data.expected_finish ? [{ label: "预计完工", value: data.expected_finish }] : []),
    ...(data.source ? [{ label: "数据来源", value: data.source }] : []),
  ];
}

const WorkOrderCardRenderer: ToolCallMessagePartComponent<WorkOrderArgs, unknown> = (part) => {
  const [open, setOpen] = useState(false);
  const data = parseWorkOrderCardResult(part.result);
  const artifact = part.artifact as ToolArtifact | undefined;
  const statusReady = part.status?.type === "complete" && !part.isError;
  if (!data || !statusReady || !hasWorkOrderCardComponent(part.artifact)) {
    return <ToolFallback {...part} />;
  }

  const rows = rowsFor(data);
  return (
    <ToolFallback.Root open={open} onOpenChange={setOpen}>
      <ToolFallback.Trigger
        toolName={part.toolName}
        category={artifact?.category}
        displayName={artifact?.displayName}
        skillPath={artifact?.skillPath}
        args={part.args}
        result={part.result}
        durationMs={artifact?.durationMs}
        status={part.status}
        responseDeliveryStatus={part.responseDeliveryStatus}
      />
      <ToolFallback.Content>
        <ToolFallback.Args argsText={part.argsText} />
        <SpecSheet
          className="mb-2"
          title={`工单 ${data.work_order_id}`}
          subtitle={data.product}
          progressPercent={data.progress_percent}
          badge={
            <span
              className={cn(
                field,
                mono,
                "text-foreground/85 shrink-0 rounded-full px-2.5 py-0.5 font-medium",
              )}
            >
              {data.status}
            </span>
          }
          rows={rows}
          visibleCount={rows.length}
        />
        <ToolFallback.Result result={part.result} />
      </ToolFallback.Content>
    </ToolFallback.Root>
  );
};

/** Official assistant-ui registration point for the code-published EAP card. */
export const WorkOrderCardToolUI = makeAssistantToolUI<WorkOrderArgs, unknown>({
  toolName: "mes_get_work_order",
  render: WorkOrderCardRenderer,
  display: "inline",
});
