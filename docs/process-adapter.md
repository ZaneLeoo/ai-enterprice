# 多模型过程适配层联调说明

更新时间：2026-11-07。适用提交：本任务的后端过程适配提交。`apps/chat` 由 Gemini 维护，本说明只描述服务端事件契约。

## 目标

`AgentRuntime` 不再把供应商原始 `reasoning_content` 直接发送到 SSE。DeepSeek、普通 OpenAI 兼容模型和后续其他模型都经过两层适配：`model_adapter.py` 负责供应商请求协议，`process_adapter.py` 负责用户可见过程语义。这样 Chat 端只消费标准化事件，不判断当前模型是否支持 thinking。

原始 reasoning 可以继续用于模型上下文和工具循环重放，但不进入用户事件、聊天正文或日志。后端通过系统约束要求模型在工具前直接说出意图；适配器只截取模型自己的中文说明或 thinking 首句，没有可展示内容时不伪造过程文案。

## 标准事件

工具前过程复用 `message.segment.completed`：

```json
{
  "kind": "message.segment.completed",
  "data": {
    "part_id": "model-step-1",
    "text": "我先查询工单进度，再根据返回结果回答。",
    "purpose": "commentary",
    "source": "model_commentary",
    "stage": "before_tool"
  }
}
```

字段约定：

| 字段      | 值                  | 含义                                     |
| --------- | ------------------- | ---------------------------------------- |
| `purpose` | `commentary`        | 这是执行过程说明，不是最终答案           |
| `source`  | `model_commentary`  | 模型提供了短小、中文、可展示的工具前说明 |
| `source`  | `reasoning_summary` | 从 thinking 内容截取第一句中文           |
| `stage`   | `before_tool`       | 即将调用一个或多个工具                   |

正常流程示例：

```text
message.segment.completed  stage=before_tool  我先查询工单进度。
tool.started
tool.completed
message.delta
message.completed          最终自然语言回答
```

当模型没有原生 thinking 时，只有模型在工具前输出了可展示的中文说明才会有 `before_tool`；没有说明时直接展示工具卡片。工具完成后不额外生成过程套话，没有工具调用的普通回答也不强行增加过程卡片。

## reasoning.delta 的兼容规则

新运行不再由后端产生供应商原始 `reasoning.delta`。`reasoning.delta` 作为旧事件回放兼容类型保留，历史事件可以继续渲染；前端新逻辑应优先处理 `message.segment.completed`，不要等待 `reasoning.delta` 才显示过程。

Gemini 可以将 `message.segment.completed` 映射到 assistant-ui `RunActivity` 的 commentary 节点：当前 `stage=before_tool` 表示工具前说明，`source` 可作为调试信息，不需要展示给终端用户。现有 `message.delta` 仍表示已确认用途的正文增量，`message.completed` 仍是最终答案权威版本。

## 工具失败与最终回答

工具失败事件仍保留工具卡片所需的安全详情和耗时：

```json
{
  "kind": "tool.failed",
  "data": {
    "tool_call_id": "calc-1",
    "name": "calculator",
    "summary": "{\"error\":\"invalid_expression\",\"message\":\"除零\"}",
    "duration_ms": 9
  }
}
```

同一个 `tool_call_id` 最多产生一个终态失败事件。最终回答经过后端静默清理：当本次运行发生工具失败时，错误 JSON 代码块和错误字典直接移除，并在 `message.completed.data.redacted_tool_errors` 给出清理数量。若清理后没有正文，后端只保留通用失败说明。Gemini 不需要在 Chat 端再次做正则清理。

最终回答可能是：

```text
计算器调用失败，表达式格式不正确，请修改表达式后重试。
```

而不是再次复制工具返回的 JSON。工具卡片仍然可以展开查看原始安全摘要。

## Prompt 保护

后端把统一过程约束追加到默认 Agent 提示词和后台保存的自定义 Agent 提示词之后，因此默认 Agent 和已发布 Agent 都受同一规则保护：过程使用一至两句简洁中文，最终回答不重复工具 JSON。该规则是模型引导；事件适配器和最终回答清理提供协议层兜底。

## Gemini 接入检查

- `message.segment.completed` 且 `purpose=commentary`：进入 RunActivity commentary。
- `stage=before_tool`：显示工具意图。
- 工具完成后：继续展示工具卡片和最终回答，不增加额外整理步骤。
- `reasoning.delta`：仅兼容历史，不为新运行设计新的原始 reasoning UI。
- `message.completed`：使用其 `text` 覆盖同一 part 的临时正文。
- `tool.failed`：按 `tool_call_id` 合并；服务端已经保证同一次运行不重复发终态失败。
- `redacted_tool_errors`：可作为调试数据，不需要额外展示。

本次后端改造没有修改 `apps/chat`，也没有改变 SSE 游标、`transcript-events` 路径、Run ID 或工具耗时字段。
