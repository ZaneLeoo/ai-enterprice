"use client";

// Adapted from https://r.assistant-ui.com/elements-elicitation-form.json.
import { useId, useRef, type ComponentProps } from "react";
import { CheckIcon, Loader2Icon, MessageCircleQuestionIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { useIsomorphicLayoutEffect } from "../utils/useIsomorphicLayoutEffect";
import { field, ghostButton, inkButton, mono, paper } from "./surfaces";

export type ElicitationState = "request" | "accepted" | "declined" | "inactive";

export interface ElicitationField {
  name: string;
  label: string;
  description: string;
  value: string;
  options: readonly { label: string; description: string }[];
  customSelected: boolean;
}

export function ElicitationForm({
  fields,
  state,
  busy = false,
  error,
  onFieldChange,
  onAccept,
  onDecline,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children" | "onChange"> & {
  fields: readonly ElicitationField[];
  state: ElicitationState;
  busy?: boolean;
  error?: string;
  onFieldChange?: (name: string, value: string, custom: boolean) => void;
  onAccept?: () => void;
  onDecline?: () => void;
}) {
  const fieldPrefix = useId();
  const focusedElementRef = useRef<HTMLElement | null>(null);
  const receiptRef = useRef<HTMLParagraphElement>(null);
  const interactive = state === "request" && onFieldChange !== undefined;
  const missingRequired = fields.length === 0 || fields.some((item) => !item.value.trim());

  // The registry's receipt-focus behavior keeps keyboard focus on the resulting receipt.
  useIsomorphicLayoutEffect(() => {
    const focused = focusedElementRef.current;
    if (focused && !focused.isConnected) {
      focusedElementRef.current = null;
      if (focused.ownerDocument.activeElement === focused.ownerDocument.body)
        receiptRef.current?.focus({ preventScroll: true });
    }
  });

  const statusLabel =
    state === "accepted"
      ? "已回答"
      : state === "declined"
        ? "提问已取消"
        : state === "inactive"
          ? "提问已失效"
          : "等待你的回答";

  return (
    <div
      {...props}
      data-slot="elicitation-form"
      data-state={state}
      aria-busy={busy}
      className={cn(paper, "flex w-full max-w-lg flex-col gap-3.5 rounded-[20px] p-4", className)}
      onFocusCapture={(event) => {
        props.onFocusCapture?.(event);
        focusedElementRef.current = event.target as HTMLElement;
      }}
      onBlurCapture={(event) => {
        props.onBlurCapture?.(event);
        if (
          event.target.isConnected &&
          !event.currentTarget.contains(
            event.relatedTarget ?? event.currentTarget.ownerDocument.activeElement,
          )
        )
          focusedElementRef.current = null;
      }}
    >
      <div className="flex items-center gap-2.5">
        <span className="bg-foreground/[0.05] text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-lg">
          <MessageCircleQuestionIcon aria-hidden="true" className="size-3.5" />
        </span>
        <span className="min-w-0 flex-1 text-sm font-medium">补充信息</span>
        {interactive && <span className={cn(mono, "text-muted-foreground")}>{statusLabel}</span>}
      </div>
      <div className="flex flex-col gap-4">
        {fields.map((item, index) => {
          const labelId = `${fieldPrefix}-${index}`;
          const inputId = `${labelId}-input`;
          return (
            <div key={item.name} className="flex min-w-0 flex-col gap-2">
              <div>
                <p className={cn(mono, "text-muted-foreground")}>{item.label}</p>
                <p id={labelId} className="text-sm font-medium break-words">
                  {item.description}
                </p>
              </div>
              {interactive ? (
                <>
                  <div role="group" aria-labelledby={labelId} className="flex flex-col gap-1.5">
                    {item.options.map((option) => {
                      const selected = !item.customSelected && option.label === item.value;
                      return (
                        <button
                          key={option.label}
                          type="button"
                          aria-pressed={selected}
                          disabled={busy}
                          onClick={() => onFieldChange(item.name, option.label, false)}
                          className={cn(
                            "focus-visible:ring-ring flex flex-col gap-0.5 rounded-xl px-3 py-2 text-start text-sm transition-colors outline-none focus-visible:ring-2 disabled:cursor-wait disabled:opacity-60",
                            selected ? "bg-foreground text-background" : field,
                          )}
                        >
                          <span>{option.label}</span>
                          <span
                            className={cn(
                              "text-xs",
                              selected ? "opacity-80" : "text-muted-foreground",
                            )}
                          >
                            {option.description}
                          </span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      aria-pressed={item.customSelected}
                      disabled={busy}
                      onClick={() => onFieldChange(item.name, "", true)}
                      className={cn(
                        "focus-visible:ring-ring rounded-xl px-3 py-2 text-start text-sm outline-none focus-visible:ring-2 disabled:cursor-wait disabled:opacity-60",
                        item.customSelected ? "bg-foreground text-background" : field,
                      )}
                    >
                      自定义回答
                    </button>
                  </div>
                  {item.customSelected && (
                    <label htmlFor={inputId} className="flex flex-col gap-1 text-xs">
                      <span className="text-muted-foreground">{item.label}的自定义回答</span>
                      <input
                        id={inputId}
                        value={item.value}
                        disabled={busy}
                        maxLength={2000}
                        aria-required="true"
                        onChange={(event) =>
                          onFieldChange(item.name, event.currentTarget.value, true)
                        }
                        className={cn(
                          field,
                          "focus-visible:ring-ring rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-2",
                        )}
                      />
                    </label>
                  )}
                </>
              ) : (
                item.value && (
                  <p className="text-sm whitespace-pre-wrap break-words">{item.value}</p>
                )
              )}
            </div>
          );
        })}
      </div>
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      {interactive ? (
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onDecline}
            className={cn(ghostButton, "h-9 px-3.5 text-xs font-medium disabled:opacity-40")}
          >
            取消提问
          </button>
          <button
            type="button"
            onClick={onAccept}
            disabled={busy || missingRequired}
            className={cn(
              inkButton,
              "focus-visible:ring-ring flex h-9 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-40",
            )}
          >
            {busy && (
              <Loader2Icon
                aria-hidden="true"
                className="size-3.5 animate-spin motion-reduce:animate-none"
              />
            )}
            {busy ? "正在提交…" : error ? "重试提交" : "提交回答"}
          </button>
        </div>
      ) : (
        <p
          ref={receiptRef}
          role="status"
          tabIndex={-1}
          className="text-muted-foreground flex items-center gap-2 text-xs"
        >
          {state === "accepted" ? (
            <CheckIcon aria-hidden="true" className="size-3.5" />
          ) : (
            <XIcon aria-hidden="true" className="size-3.5" />
          )}
          {statusLabel}
        </p>
      )}
    </div>
  );
}
