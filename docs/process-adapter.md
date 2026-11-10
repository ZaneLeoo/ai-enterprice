# 多模型过程适配层联调说明

更新时间：2026-11-11。服务端标准事件由 Chat 的 assistant-ui External Store adapter 消费；本次流式与引用修复同时接通前端。

## 目标

`AgentRuntime` 不再把供应商原始 `reasoning_content` 直接发送到 SSE。DeepSeek、普通 OpenAI 兼容模型和后续其他模型都经过两层适配：`model_adapter.py` 负责供应商请求协议，`process_adapter.py` 负责用户可见过程语义。这样 Chat 端只消费标准化事件，不判断当前模型是否支持 thinking。

原始 reasoning 可以继续用于模型上下文和工具循环重放，但不进入用户事件、聊天正文或日志。后端通过系统约束要求模型在工具前直接说出意图；适配器只截取模型自己的中文说明或 thinking 首句，没有可展示内容时不伪造过程文案。

## 标准事件

工具前过程复用 `message.segment.completed`：

```json
{
  "kind": "message.segment.completed",
  "data": {
    "part_id": "model-step-1:process",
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

过程摘要使用独立的 `:process` 片段 ID，永不与正文共用。thinking 满足首句提取条件时可先发一条短摘要；没有原生 thinking 或可展示说明时，工具卡片自描述，不生成套话。

正文 `message.delta` 按供应商增量立即发送，不因 Agent 绑定了工具而等待回合结束。标准工具协议可能在普通文本之后才报告 tool call；已经展示的自然语言保留原位，不在回合结束后改为折叠 commentary。尚未发出正文、但已明确有工具信号时，可以提取一句模型说明。优先保证首轮直接回答、多步工具后的回答和停止前部分内容都真实流式可见。

## reasoning.delta 已移除

`reasoning.delta` 已从新旧 `transcript-events` 回放契约移除。新运行和历史回放统一使用 `message.segment.completed` 表达可展示的过程说明；服务端不会把供应商原始 reasoning 作为事件重新暴露。前端不应再为 `reasoning.delta` 保留回放分支。

`message.segment.completed` 映射到 assistant-ui `RunActivity` 的 commentary 节点；`source` 可作为调试信息，不需要展示给终端用户。`message.delta` 是即时正文增量，`message.completed` 是最终答案权威版本。

## 工具失败与最终回答

工具失败事件仍保留工具卡片所需的安全详情和耗时：

```json
{
  "kind": "tool.failed",
  "data": {
    "tool_call_id": "calc-1",
    "category": "tool",
    "name": "calculator",
    "display_name": "计算器",
    "summary": "{\"error\":\"invalid_expression\",\"message\":\"除零\"}",
    "duration_ms": 9
  }
}
```

每个 `tool.started`、`tool.completed`、`tool.failed` 和 `tool.cancelled` 都包含 `category`、`name` 和 `display_name`。普通内置工具或 MCP 工具的 `category` 为 `tool`，`display_name` 来自控制平面的工具注册表；直接实例化运行时且没有注册表元数据时，服务端使用内置工具默认中文名或工具名。

平台虚拟 Skill 文档读取仍保留 `name=read_file` 以兼容工具协议，但 `category` 为 `skill`，并额外包含 Skill 名称和相对路径：

```json
{
  "category": "skill",
  "name": "read_file",
  "display_name": "browser-skill",
  "skill_path": "references/guide.md"
}
```

前端应根据 `category` 渲染 Skill 读取或普通工具，不能再通过 `read_file` 和宿主路径正则猜测语义。

同一个 `tool_call_id` 最多产生一个终态失败事件。工具失败后的正文仍即时发送，只暂存可能为错误对象的 JSON / fenced block，确认后静默移除错误对象，完整保留正常数据和其他代码。过滤器处理跨 chunk 的键名、嵌套对象和围栏，不先输出错误 JSON 再事后撤回。`message.completed.data.redacted_tool_errors` 给出最终清理数量；没有剩余正文才使用简短失败说明。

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
- `message.completed`：使用其 `text` 覆盖同一 part 的临时正文。
- `tool.*`：按 `tool_call_id` 合并，使用 `category`、`display_name` 和可选 `skill_path` 展示；服务端已经保证同一次运行不重复发终态事件。
- `redacted_tool_errors`：可作为调试数据，不需要额外展示。

SSE 游标、`transcript-events` 路径、Run ID 和工具耗时字段保持既有契约。2026-11-11 补充知识来源 `tool.completed.data.sources` 以及官方 Sources 的 Chat 接入，详见 [Chat 组件来源](assistant-ui.md)。
