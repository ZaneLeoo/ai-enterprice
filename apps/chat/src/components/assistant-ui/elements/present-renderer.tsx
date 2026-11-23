"use client";

import { renderGenerativeUI } from "@assistant-ui/generative-ui/react";
import { styledGenerativeUILibrary } from "./generative-ui";
import type { parsePresentResult } from "./present-schema";

type PresentNode = NonNullable<ReturnType<typeof parsePresentResult>>["node"];

export default function PresentRenderer({ node }: { node: PresentNode }) {
  return (
    <div data-slot="present-generative-ui" data-aui-theme="elements" className="my-2 min-w-0">
      {renderGenerativeUI(node, styledGenerativeUILibrary, { status: "done" })}
    </div>
  );
}
