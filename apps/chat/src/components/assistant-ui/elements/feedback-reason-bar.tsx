"use client";

import { useState } from "react";
import { CheckIcon, Loader2Icon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

const FEEDBACK_REASONS = [
  "不准确",
  "答非所问",
  "遗漏重点",
  "格式欠佳",
  "引用有误",
  "其他",
] as const;

export type FeedbackReasonBarProps = {
  initialReason?: string | undefined;
  initialComment?: string | undefined;
  onSubmit: (reason: string, comment: string) => Promise<void>;
  onClose: () => void;
};

export function FeedbackReasonBar({
  initialReason = "",
  initialComment = "",
  onSubmit,
  onClose,
}: FeedbackReasonBarProps) {
  const [reason, setReason] = useState(initialReason);
  const [comment, setComment] = useState(initialComment);
  const [saving, setSaving] = useState(false);

  async function handleSave(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await onSubmit(reason, comment.trim());
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      data-slot="eap_feedback-reason-bar"
      onSubmit={(e) => void handleSave(e)}
      className="bg-muted/35 border-border/80 mt-2 ms-[22px] flex max-w-xl flex-col gap-2 rounded-xl border px-3.5 py-2.5 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-foreground/85 font-medium">
          已记录「需改进」反馈，可补充具体原因（选填）：
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭原因填写"
          className="text-muted-foreground hover:text-foreground rounded-md p-0.5 transition-colors"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="反馈原因标签">
        {FEEDBACK_REASONS.map((item) => {
          const selected = reason === item;
          return (
            <button
              key={item}
              type="button"
              aria-pressed={selected}
              onClick={() => setReason((prev) => (prev === item ? "" : item))}
              className={cn(
                "rounded-full border px-2.5 py-0.5 text-[11px] transition-colors",
                selected
                  ? "border-primary bg-primary-soft text-primary-soft-foreground font-medium"
                  : "border-border bg-background text-muted-foreground hover:text-foreground",
              )}
            >
              {item}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-2">
        <Input
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          maxLength={500}
          placeholder="补充具体问题或期望结果（选填）…"
          aria-label="反馈补充说明"
          className="h-8 flex-1 text-xs"
        />
        <Button type="submit" size="sm" className="h-8 shrink-0 px-3 text-xs" disabled={saving}>
          {saving ? (
            <Loader2Icon className="size-3.5 animate-spin" />
          ) : (
            <CheckIcon className="size-3.5" />
          )}
          <span>提交说明</span>
        </Button>
      </div>
    </form>
  );
}
