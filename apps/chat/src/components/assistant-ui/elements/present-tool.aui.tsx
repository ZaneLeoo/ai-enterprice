"use client";

import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { Component, type ReactNode } from "react";
import { styledGenerativeUILibrary } from "./generative-ui";
import { hasGenerativeUIComponent, parsePresentResult } from "./present-schema";
import { ToolFallback } from "./tool-fallback.aui";

type PresentArgs = Record<string, unknown>;

class GenerativeUIRenderBoundary extends Component<
  { fallback: ReactNode; resetKey: unknown; children: ReactNode },
  { hasError: boolean; resetKey: unknown }
> {
  state = { hasError: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  static getDerivedStateFromProps(
    props: { fallback: ReactNode; resetKey: unknown; children: ReactNode },
    state: { hasError: boolean; resetKey: unknown },
  ) {
    if (props.resetKey !== state.resetKey) {
      return { hasError: false, resetKey: props.resetKey };
    }
    return null;
  }

  override render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

const PresentToolRenderer: ToolCallMessagePartComponent<PresentArgs, unknown> = (part) => {
  const statusReady = part.status?.type === "complete" && !part.isError;
  const parsed = statusReady ? parsePresentResult(part.result) : null;
  if (!parsed || !hasGenerativeUIComponent(part.artifact)) {
    return <ToolFallback {...part} />;
  }

  return (
    <GenerativeUIRenderBoundary fallback={<ToolFallback {...part} />} resetKey={part.result}>
      <div data-slot="present-generative-ui" data-aui-theme="elements" className="my-2 min-w-0">
        {renderGenerativeUI(parsed.node, styledGenerativeUILibrary, { status: "done" })}
      </div>
    </GenerativeUIRenderBoundary>
  );
};

/** Official assistant-ui registration point for the `present` Generative UI tool. */
export const PresentToolUI = makeAssistantToolUI<PresentArgs, unknown>({
  toolName: "present",
  render: PresentToolRenderer,
});
