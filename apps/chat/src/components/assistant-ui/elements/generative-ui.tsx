"use client";

import type { GenerativeUILibrary } from "@assistant-ui/generative-ui/react";
import { defaultGenerativeUILibrary } from "@assistant-ui/generative-ui/react";
import { z } from "zod";
import { GenerativeChart } from "./generative-chart";
import { GenerativeMarkdown } from "./generative-markdown";

const markdownBase = defaultGenerativeUILibrary.Markdown!;
const chartBase = defaultGenerativeUILibrary.Chart!;
const extendedChartProperties =
  chartBase.properties instanceof z.ZodObject
    ? chartBase.properties.extend({
        variant: z.enum(["bar", "line", "sparkline", "area", "pie"]).describe("Chart variant."),
      })
    : chartBase.properties;

/**
 * Read-only subset of `@assistant-ui/generative-ui` vocabulary approved for
 * EAP's `present` tool (`assistant-ui:generative-ui`).
 * `MarkdownTextPrimitive` cannot be reused here: it reads from message-part
 * context, not a prop string.
 */
export const styledGenerativeUILibrary: GenerativeUILibrary = {
  Card: defaultGenerativeUILibrary.Card!,
  Row: defaultGenerativeUILibrary.Row!,
  Col: defaultGenerativeUILibrary.Col!,
  Fact: defaultGenerativeUILibrary.Fact!,
  Chart: {
    properties: extendedChartProperties,
    description: chartBase.description,
    render: GenerativeChart,
  },
  Table: defaultGenerativeUILibrary.Table!,
  Timeline: defaultGenerativeUILibrary.Timeline!,
  Steps: defaultGenerativeUILibrary.Steps!,
  Tabs: defaultGenerativeUILibrary.Tabs!,
  Alert: defaultGenerativeUILibrary.Alert!,
  Badge: defaultGenerativeUILibrary.Badge!,
  Header: defaultGenerativeUILibrary.Header!,
  Text: defaultGenerativeUILibrary.Text!,
  Caption: defaultGenerativeUILibrary.Caption!,
  Markdown: {
    properties: markdownBase.properties,
    streamProperties: markdownBase.streamProperties,
    description: "A markdown string, rendered with GitHub-flavored markdown.",
    render: GenerativeMarkdown,
  },
  Divider: defaultGenerativeUILibrary.Divider!,
  ListView: defaultGenerativeUILibrary.ListView!,
  ListViewItem: defaultGenerativeUILibrary.ListViewItem!,
};
