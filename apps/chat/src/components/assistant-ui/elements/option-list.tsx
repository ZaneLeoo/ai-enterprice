"use client";

// Adapted from https://r.assistant-ui.com/elements-option-list.json.
// EAP uses a controlled single selection; QuestionFlow explicitly confirms each step.
import type { ComponentProps } from "react";
import { RadioGroup } from "radix-ui";
import { CheckIcon } from "lucide-react";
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
      className={cn("flex w-full flex-col gap-1", className)}
    >
      {options.map((option, index) => (
        <RadioGroup.Item
          key={option.id}
          value={option.id}
          disabled={disabled}
          className={cn(
            "group hover:bg-accent/70 focus-visible:ring-ring/50 data-[state=checked]:bg-primary-soft/75 data-[state=checked]:text-primary-soft-foreground data-[state=checked]:ring-primary/25 flex w-full cursor-pointer items-start gap-3 rounded-xl px-3 py-2 text-start transition-colors outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 data-[state=checked]:ring-1",
          )}
        >
          <span
            aria-hidden="true"
            className="text-muted-foreground/75 group-data-[state=checked]:text-primary-soft-foreground mt-0.5 w-4 shrink-0 text-xs font-medium tabular-nums"
          >
            {index + 1}.
          </span>
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5 leading-snug">
            <span className="text-foreground group-data-[state=checked]:text-primary-soft-foreground text-sm font-medium break-words">
              {option.label}
            </span>
            {option.description && (
              <>
                {" "}
                <span className="text-muted-foreground text-xs break-words">
                  {option.description}
                </span>
              </>
            )}
          </span>
          <span
            aria-hidden="true"
            className="border-foreground/20 group-data-[state=checked]:border-primary group-data-[state=checked]:bg-primary group-data-[state=checked]:text-primary-foreground mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors"
          >
            <RadioGroup.Indicator className="flex items-center justify-center">
              <CheckIcon className="size-2.5 stroke-[3]" />
            </RadioGroup.Indicator>
          </span>
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}
