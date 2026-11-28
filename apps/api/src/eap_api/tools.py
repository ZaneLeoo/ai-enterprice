"""Code-published tools; untrusted Office code only executes through isolated jobs."""

import ast
import json
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal, DecimalException, localcontext

from langchain_core.tools import BaseTool, tool

from eap_api.artifact_contract import SubmitArtifact, office_tools
from eap_api.business_data_contract import present_business_data_tool
from eap_api.business_detail_contract import present_business_detail_tool
from eap_api.confirmation_contract import RequestConfirmation, confirm_action_tool
from eap_api.generative_ui import COMPONENT_ID, normalize_node, present_parameters
from eap_api.interaction_contract import AskQuestion, interaction_tools
from eap_api.model_config import ModelSettings
from eap_api.sandbox_contract import ExecutePythonSandbox, sandbox_tools
from eap_api.web_search import create_web_tools
from eap_api.workspace import local_workspace_catalog_tool


def calculate(expression: str) -> str:
    if len(expression) > 200:
        raise ValueError("表达式过长")
    try:
        tree = ast.parse(expression, mode="eval")
    except (SyntaxError, ValueError):
        raise ValueError("表达式格式错误") from None
    if len(list(ast.walk(tree))) > 80:
        raise ValueError("表达式过于复杂")

    def visit(node: ast.AST) -> Decimal:
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            result = Decimal(str(node.value))
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            operand = visit(node.operand)
            result = -operand if isinstance(node.op, ast.USub) else operand
        elif isinstance(node, ast.BinOp) and isinstance(
            node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)
        ):
            left, right = visit(node.left), visit(node.right)
            match node.op:
                case ast.Add():
                    result = left + right
                case ast.Sub():
                    result = left - right
                case ast.Mult():
                    result = left * right
                case _:
                    result = left / right
        else:
            raise ValueError("仅支持数字、括号和加减乘除")
        if not result.is_finite() or abs(result) > Decimal("1e30"):
            raise ValueError("数值超出范围")
        return result

    try:
        with localcontext() as context:
            context.prec = 28
            result = visit(tree.body)
            return format(result.normalize(), "f")
    except DecimalException:
        raise ValueError("除零或数值无效") from None


@tool
def calculator(expression: str) -> str:
    """计算最多 200 字符的加减乘除和括号表达式；不支持代码或函数调用。"""
    try:
        return json.dumps({"result": calculate(expression)}, ensure_ascii=False)
    except ValueError as error:
        return json.dumps(
            {"error": "invalid_expression", "message": str(error)}, ensure_ascii=False
        )


def current_time(zone: str, now: datetime) -> str:
    zones = {"UTC": UTC, "Asia/Shanghai": timezone(timedelta(hours=8))}
    if zone not in zones:
        return json.dumps({"error": "unsupported_timezone"})
    return json.dumps({"timezone": zone, "datetime": now.astimezone(zones[zone]).isoformat()})


@tool
def get_current_time(timezone_name: str = "Asia/Shanghai") -> str:
    """获取当前时间，支持 Asia/Shanghai 或 UTC。"""
    return current_time(timezone_name, datetime.now(UTC))


@tool(args_schema=present_parameters())
def present(**node: object) -> str:
    """使用 assistant-ui 官方只读词表展示图表、表格、指标、看板或时间线。

    参数直接为包含 _type 的根节点；组合布局使用 children 数组。Chart 使用
    variant=line/bar/area/sparkline/pie，及 data=[{label,value}] 或 series。
    不执行代码或外部请求；示例数据须显式标注，业务数据须来自授权查询。
    """
    try:
        result = {"ui_component": COMPONENT_ID, "node": normalize_node(node)}
    except ValueError as error:
        result = {"error": "invalid_ui_node", "message": str(error)}
    return json.dumps(result, ensure_ascii=False, allow_nan=False)


present.metadata = {"eap_ui_component": COMPONENT_ID}


def builtin_tools(
    *,
    model_settings: ModelSettings | None = None,
    artifact_submit: SubmitArtifact | None = None,
    ask_question: AskQuestion | None = None,
    confirm_action: RequestConfirmation | None = None,
    sandbox_execute: ExecutePythonSandbox | None = None,
) -> list[BaseTool]:
    return [
        get_current_time,
        calculator,
        present,
        present_business_data_tool(),
        present_business_detail_tool(),
        *create_web_tools(model_settings=model_settings),
        *office_tools(artifact_submit),
        *sandbox_tools(sandbox_execute),
        *interaction_tools(ask_question),
        confirm_action_tool(confirm_action),
        local_workspace_catalog_tool(),
    ]
