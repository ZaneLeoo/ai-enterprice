"use client";

import { makeAssistantToolUI, type ToolCallMessagePartComponent } from "@assistant-ui/react";
import { Component, lazy, Suspense, type ReactNode } from "react";
import { Skeleton } from "../../ui/skeleton";
import { hasGenerativeUIComponent, parsePresentResult } from "./present-schema";
import { ToolFallback } from "./tool-fallback.aui";

const PresentRenderer = lazy(() => import("./present-renderer"));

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
      <Suspense fallback={<Skeleton className="my-2 h-32 w-full rounded-xl" />}>
        <PresentRenderer node={parsed.node} />
      </Suspense>
    </GenerativeUIRenderBoundary>
  );
};

/** Official assistant-ui registration point for the `present` Generative UI tool. */
export const PresentToolUI = makeAssistantToolUI<PresentArgs, unknown>({
  toolName: "present",
  render: PresentToolRenderer,
});
