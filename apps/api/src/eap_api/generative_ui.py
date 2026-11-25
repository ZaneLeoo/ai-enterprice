"""Bounded, read-only subset of assistant-ui's flat present vocabulary (0.0.9).

The model-facing schema follows buildPresentParameters: one plain object with
merged optional props, not a discriminated union. Execution additionally checks
each selected component's props, tree limits and finite JSON values.
"""

import json
import re
from copy import deepcopy
from typing import Any, cast

from jsonschema import Draft202012Validator

from eap_api.redaction import SECRET_TEXT

COMPONENT_ID = "assistant-ui:generative-ui"
TOOL_ID = "builtin:present"
MAX_DEPTH = 6
MAX_NODES = 100
MAX_BYTES = 65536
QUOTED_SECRET = re.compile(
    r'("[^"\n]*(?:password|passwd|secret|token|api.?key|authorization|cookie|credential|private.?key)'
    r'[^"\n]*"\s*:\s*)"(?:\\.|[^"\\])*"',
    re.IGNORECASE,
)

PRESENT_GUIDANCE = (
    "当用户要求折线图、柱状图、面积图、饼图、占比图、趋势图、指标卡、数据看板、时间线或结构化表格时，"
    "优先调用已提供的 present 工具，用其组件词表输出界面，正文仅作简短总结，不重复绘制 ASCII 图。"
    "present 入参直接是 {_type, ...属性, children} 根节点，不要包裹 node 或 props；"
    "Chart 必须提供 variant (line/bar/area/sparkline/pie) 及 data 或 series，折线图通常设置 showAxis=true，"
    "饼图(variant='pie')使用非负 data=[{label, value}] 且通常设置 showLegend=true；"
    "严格使用所选组件的属性；图表标题放在外层 Card.title，不要给 Chart 添加 title。"
    "组件沿用官方默认主题，通常无需设置 background。"
    "只展示已获授权取得的数据，不要编造业务数据；用户明确要求随机/示例数据时，"
    "在图表标题或 Caption 中标明是模拟示例。present 校验失败时按错误提示修正后重试；"
    "返回 error 表示展示失败，只有工具返回成功节点才能声称已生成图表。"
)


def text(max_length: int = 2000) -> dict[str, Any]:
    return {"type": "string", "maxLength": max_length}


def enum(*values: str) -> dict[str, Any]:
    return {"type": "string", "enum": list(values)}


def array(items: dict[str, Any], maximum: int, *, minimum: int = 0) -> dict[str, Any]:
    return {"type": "array", "items": items, "minItems": minimum, "maxItems": maximum}


def obj(properties: dict[str, Any], *required: str) -> dict[str, Any]:
    return {
        "type": "object",
        "properties": properties,
        "required": list(required),
        "additionalProperties": False,
    }


BOOL = {"type": "boolean"}
SPACING = {"type": "integer", "minimum": 0, "maximum": 8}
ALIGN = enum("start", "center", "end")
JUSTIFY = enum("start", "center", "end", "between")
TONE = enum("info", "success", "warning", "danger")
COLOR = enum("emphasis", "secondary", "alpha-70", "white", "white-70", "white-50")
# Exact, JS-safe bounds survive JSONB and provider schema parsers. SiliconFlow
# returns HTTP 500 for a 1e100 bound, while this same schema with 1e15 succeeds.
NUMBER = {"type": "number", "minimum": -(10**15), "maximum": 10**15}
POINT = obj({"label": text(120), "value": NUMBER}, "label", "value")
SERIES = obj(
    {
        "key": text(120),
        "label": text(120),
        "color": COLOR,
        "data": array(POINT, 200, minimum=1),
    },
    "label",
    "data",
)
STEP = obj({"title": text(200), "detail": text()}, "title")

# These are schemas for component props, not executable UI or CSS. Unknown props
# (including _action, $action, src, HTML and event handlers) fail closed.
COMPONENTS: dict[str, tuple[str, dict[str, Any]]] = {
    "Card": (
        "信息卡片；可选 title/padding/background，children 为内容。",
        obj(
            {
                "title": text(200),
                "padding": SPACING,
                "background": {"anyOf": [BOOL, {"type": "string", "pattern": "^#[0-9a-fA-F]{6}$"}]},
            }
        ),
    ),
    "Row": (
        "横向布局；gap/align/justify 与 children。",
        obj({"gap": SPACING, "align": ALIGN, "justify": JUSTIFY}),
    ),
    "Col": (
        "纵向布局；gap/align 与 children。",
        obj({"gap": SPACING, "align": ALIGN, "justify": JUSTIFY}),
    ),
    "Fact": (
        "指标；必填 label/value，可选 delta/trend/upIsGood。",
        obj(
            {
                "label": text(200),
                "value": text(),
                "delta": text(200),
                "trend": enum("up", "down", "flat"),
                "upIsGood": BOOL,
            },
            "label",
            "value",
        ),
    ),
    "Chart": (
        "图表；必填 variant (line/bar/area/sparkline/pie) 及 data 或 series；可选 showAxis/showLegend/stacked/color。",
        obj(
            {
                "variant": enum("line", "bar", "area", "sparkline", "pie"),
                "data": array(POINT, 200, minimum=1),
                "series": array(SERIES, 8, minimum=1),
                "showAxis": BOOL,
                "showLegend": BOOL,
                "stacked": BOOL,
                "color": COLOR,
            },
            "variant",
        ),
    ),
    "Table": (
        "表格；必填 columns (label/align) 和 rows (逐行单元格数组)，可选 sortable。",
        obj(
            {
                "columns": array(
                    obj({"label": text(200), "align": enum("start", "end")}, "label"), 20, minimum=1
                ),
                "rows": array(array({"anyOf": [text(), NUMBER]}, 20, minimum=1), 200),
                "sortable": BOOL,
            },
            "columns",
            "rows",
        ),
    ),
    "Timeline": (
        "时间线；必填 items，每项含 time/title，可选 detail。",
        obj(
            {
                "items": array(
                    obj({"time": text(120), "title": text(200), "detail": text()}, "time", "title"),
                    100,
                    minimum=1,
                )
            },
            "items",
        ),
    ),
    "Steps": (
        "步骤；必填 steps，每项含 title 和可选 detail。",
        obj({"steps": array(STEP, 100, minimum=1)}, "steps"),
    ),
    "Tabs": (
        "页签；必填 tabs 标签及一一对应的 children 面板，可选 label。",
        obj({"tabs": array(text(120), 20, minimum=1), "label": text(200)}, "tabs"),
    ),
    "Alert": (
        "提示；title/description/tone。",
        obj({"title": text(200), "description": text(), "tone": TONE}),
    ),
    "Badge": (
        "状态标记；必填 value，可选 variant。",
        obj({"value": text(200), "variant": TONE}, "value"),
    ),
    "Header": (
        "标题；必填 text，可选 size。",
        obj({"text": text(200), "size": enum("sm", "md", "lg", "xl")}, "text"),
    ),
    "Text": ("文本；必填 value。", obj({"value": text()}, "value")),
    "Caption": ("辅助说明；必填 value。", obj({"value": text()}, "value")),
    "Markdown": ("Markdown 文本；必填 value，不执行 HTML。", obj({"value": text(8000)}, "value")),
    "Divider": ("分隔线；可选 flush。", obj({"flush": BOOL})),
    "ListView": ("列表容器；children 为 ListViewItem。", obj({})),
    "ListViewItem": ("只读列表行；children 为展示内容。", obj({})),
}
CONTAINERS = frozenset({"Card", "Row", "Col", "Tabs", "ListView", "ListViewItem"})


def present_parameters() -> dict[str, Any]:
    """Match the official flat root shape while advertising the allowed subset."""
    properties: dict[str, Any] = {
        "_type": {
            **enum(*COMPONENTS),
            "description": " ".join(f"{name}: {entry[0]}" for name, entry in COMPONENTS.items()),
        },
        "_key": text(120),
    }
    for _, schema in COMPONENTS.values():
        for key, value in schema["properties"].items():
            previous = properties.get(key)
            if previous is None:
                properties[key] = deepcopy(value)
            elif previous != value:
                alternatives = previous.get("anyOf", [previous])
                if value not in alternatives:
                    properties[key] = {"anyOf": [*alternatives, deepcopy(value)]}
    properties["children"] = array({"$ref": "#/$defs/node"}, MAX_NODES)
    node = obj(properties, "_type")
    return {
        **deepcopy(node),
        "description": f"只读组件树，根节点计第1层，最多{MAX_DEPTH}层/{MAX_NODES}个节点/{MAX_BYTES}字节。",
        "$defs": {"node": deepcopy(node)},
    }


def has_component(components: Any) -> bool:
    if isinstance(components, (list, tuple)):
        for raw in cast(list[Any], components):
            if isinstance(raw, dict):
                item = cast(dict[str, Any], raw)
                version = item.get("version")
                if item.get("id") == COMPONENT_ID and type(version) is int and version >= 1:
                    return True
    return False


def normalize_node(value: Any) -> dict[str, Any]:
    """Validate first, then redact only strings without truncating valid arrays."""
    try:
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False)
        size = len(encoded.encode("utf-8"))
    except (TypeError, ValueError, OverflowError, RecursionError, UnicodeError):
        raise ValueError("组件树必须为有限数值和文本组成的 JSON 对象。") from None
    if size > MAX_BYTES:
        raise ValueError(f"组件树不得超过 {MAX_BYTES} 字节。")
    count = 0

    def visit(raw: Any, depth: int) -> dict[str, Any]:
        nonlocal count
        count += 1
        if depth > MAX_DEPTH or count > MAX_NODES:
            raise ValueError(f"组件树最多 {MAX_DEPTH} 层、{MAX_NODES} 个节点。")
        if not isinstance(raw, dict):
            raise ValueError("组件节点必须是包含 _type 的对象。")  # noqa: TRY004 -- one recoverable validation error contract
        node = cast(dict[str, Any], raw)
        kind = node.get("_type")
        if not isinstance(kind, str) or kind not in COMPONENTS:
            raise ValueError("未知组件 _type；请使用 present 词表中的组件。")
        props = {
            key: value for key, value in node.items() if key not in {"_type", "_key", "children"}
        }
        schema = COMPONENTS[kind][1]
        properties = cast(dict[str, Any], schema["properties"])
        unknown = props.keys() - properties.keys()
        if unknown:
            names = ", ".join(
                key if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", key) else "[未知字段]"
                for key in sorted(unknown)[:10]
            )
            allowed = ", ".join(properties) or "无额外属性"
            hint = " 图表标题请放在外层 Card.title 或 Header.text。" if kind == "Chart" else ""
            raise ValueError(f"{kind} 不支持属性 {names}；允许：{allowed}。{hint}")
        validator = Draft202012Validator(schema)
        error = next(validator.iter_errors(props), None)  # pyright: ignore[reportUnknownMemberType] -- upstream jsonschema types
        if error:
            path = ".".join(str(part) for part in error.path)
            raise ValueError(f"{kind} 的 {path or '属性'} 不符合组件 Schema（{error.validator}）。")
        if "_key" in node and (not isinstance(node["_key"], str) or len(node["_key"]) > 120):
            raise ValueError("_key 必须是最多120字符的字符串。")
        raw_children = node.get("children", [])
        if not isinstance(raw_children, list) or len(cast(list[Any], raw_children)) > MAX_NODES:
            raise ValueError("children 必须是受限的组件数组。")
        children = cast(list[Any], raw_children)
        if children and kind not in CONTAINERS:
            raise ValueError(f"{kind} 不接受 children。")
        if kind == "Chart" and not (props.get("data") or props.get("series")):
            raise ValueError("Chart 必须提供非空 data 或 series。")
        if kind == "Chart" and props.get("variant") == "pie":
            raw_series = cast(list[dict[str, Any]], props.get("series") or [])
            pie_points = cast(
                list[dict[str, Any]],
                props.get("data") or (raw_series[0]["data"] if raw_series else []),
            )
            if (
                any(float(point["value"]) < 0 for point in pie_points)
                or sum(float(point["value"]) for point in pie_points) <= 0
            ):
                raise ValueError("饼图数据须为非负数，且总和大于 0。")
        if kind == "Markdown" and re.search(r"!\s*\[", props["value"]):
            raise ValueError("只读 Markdown 不加载外部图片，请使用文字说明。")
        if kind == "Table" and any(len(row) != len(props["columns"]) for row in props["rows"]):
            raise ValueError("Table 每行单元格数量须与 columns 一致。")
        if kind == "Tabs" and len(props["tabs"]) != len(children):
            raise ValueError("Tabs 的 tabs 数量须与 children 面板数量一致。")
        if kind == "ListView" and any(
            not isinstance(child, dict)
            or cast(dict[str, Any], child).get("_type") != "ListViewItem"
            for child in children
        ):
            raise ValueError("ListView 仅接受 ListViewItem 子节点。")
        # Official 0.0.9 background is a CSS color, not a boolean. Boolean hints
        # retain the official theme's normal Card surface (no inline override).
        if kind == "Card" and isinstance(props.get("background"), bool):
            props.pop("background")
        if kind == "Col":
            props.pop("justify", None)  # Official Col only consumes align/gap.
        if kind == "Chart" and "series" in props:
            props["series"] = [
                {key: val for key, val in series.items() if key != "key"}
                for series in props["series"]
            ]
        normalized = {"_type": kind, **props}
        if "_key" in node:
            normalized["_key"] = node["_key"]
        if "children" in node:
            normalized["children"] = [visit(child, depth + 1) for child in children]
        return normalized

    def scrub(item: Any) -> Any:
        if isinstance(item, str):
            quoted = QUOTED_SECRET.sub(lambda match: match[1] + '"[redacted]"', item)
            return SECRET_TEXT.sub(lambda match: (match[1] or "") + "[redacted]", quoted)
        if isinstance(item, dict):
            return {key: scrub(child) for key, child in cast(dict[str, Any], item).items()}
        if isinstance(item, list):
            return [scrub(child) for child in cast(list[Any], item)]
        return item

    normalized = scrub(visit(value, 1))
    count = 0
    normalized = visit(normalized, 1)
    if len(json.dumps(normalized, ensure_ascii=False).encode("utf-8")) > MAX_BYTES:
        raise ValueError(f"组件树不得超过 {MAX_BYTES} 字节。")
    return normalized


def presentation_result(value: Any) -> dict[str, Any]:
    """Only validated successful present results may cross the rendering boundary."""
    if (
        not isinstance(value, dict)
        or cast(dict[str, Any], value).get("ui_component") != COMPONENT_ID
    ):
        raise ValueError("不是受支持的 present 结果。")
    return {
        "ui_component": COMPONENT_ID,
        "node": normalize_node(cast(dict[str, Any], value).get("node")),
    }
