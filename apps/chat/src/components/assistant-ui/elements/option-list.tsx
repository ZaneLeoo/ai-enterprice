"use client";

// Adapted from https://r.assistant-ui.com/elements-option-list.json.
// EAP uses a controlled single selection; QuestionFlow explicitly confirms each step.
import type { ComponentProps } from "react";
import { RadioGroup } from "radix-ui";
import { Button } from "../../ui/button";
import { cn } from "@/lib/utils";

export interface OptionListOption {
  id: string;
  label: string;
  description?: string | undefined;
}

export function OptionList({
  options,
  value,
  onValueChange,
  disabled,
  className,
  ...props
}: Omit<ComponentProps<typeof RadioGroup.Root>, "children" | "onValueChange"> & {
  options: readonly OptionListOption[];
  onValueChange: (value: string) => void;
}) {
  return (
    <RadioGroup.Root
      {...props}
      data-slot="option-list"
      orientation="vertical"
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
      className={cn("flex w-full flex-col gap-2", className)}
    >
      {options.map((option) => (
        <RadioGroup.Item key={option.id} value={option.id} asChild>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            className="data-[state=checked]:border-foreground/40 data-[state=checked]:bg-muted h-auto min-h-11 w-full items-center justify-start gap-3 px-3 py-2.5 text-start font-normal whitespace-normal shadow-none"
          >
            <span
              aria-hidden="true"
              className="border-foreground/40 flex size-4 shrink-0 items-center justify-center rounded-full border"
            >
              <RadioGroup.Indicator className="bg-foreground size-2 rounded-full" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-sm break-words">{option.label}</span>
              {option.description && (
                <span className="text-muted-foreground text-xs break-words">
                  {option.description}
                </span>
              )}
            </span>
          </Button>
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}
