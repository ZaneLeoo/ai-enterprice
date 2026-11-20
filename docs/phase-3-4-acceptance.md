# Phase 3.4 多模型用量统计与积分验收记录

> 本文为历史验收记录。当前实现见 [治理能力退役说明](phase-3-governance-design.md)。

2026-11-08。完成后端模型用量标准化、版本化价格目录、内部积分账户、最低额度准入和用量查询接口。未建设支付、充值、套餐或供应商账单对账。

## 交付

- `model_adapter.py` 为 ChatOpenAI/ChatDeepSeek 开启 `stream_usage=True`。
- AgentRuntime 将每个模型调用标准化为 `model.usage`：普通输入、缓存命中输入、推理 Token、输出正文 Token、是否估算、Provider 和模型名。
- 供应商缺少 Usage 或用户取消时，按已知输入/推理/输出内容估算，记录 `is_estimated=true`；取消不会绕过积分扣减。
- 新建 Run 前按用户积分账户执行最低启动预留；每次模型调用落真实或估算用量并扣减，Run 结束释放未使用预留，允许少量负余额完成当前 Run。
- 迁移新增版本化价格表、用户积分账户、幂等预留、用量记录和积分流水；价格缺失时使用明确的技术积分兜底，不伪造金额。
- 管理接口提供价格版本、积分账户、用量记录和聚合统计：`/api/v1/admin/usage/prices`、`/accounts`、`/records`、`/summary` 和 `/summary/daily`。

## 验证

```powershell
. ./scripts/activate-tools.ps1
pnpm check
Get-Content -Raw scripts/verify-migrations.py | docker compose run --rm --no-deps -T api /app/.venv/bin/python -
```

后端测试覆盖流式模型开启 Usage、四类 Token 提取、缺失 Usage 估算、缓存/推理/正文拆分和既有 Agent/工具回归。

## 边界

当前积分账户按租户用户维度建立，Agent 归属记录在用量明细中；管理员可通过价格目录区分 Provider/Model。租户级、Agent 级独立配额、复杂套餐和支付体系属于后续治理扩展。Chat 左下角积分展示暂不在本提交中实现。

后续更新：3.7 已补充租户/用户/Agent 配额和 `/usage/me`；积分只允许当前已准入模型步骤透支，下一步重新检查。用量历史与每日计数独立于聊天删除保留。详见 [Phase 3 治理验收](phase-3-acceptance.md)。上文保留 3.4 当时的交付范围。
