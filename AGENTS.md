# EAP 开发约定

## 需求依据

阅读仓库同级 PRD 目录中的 EAP_PRD_v1.6_Development_Plan.docx 和
EAP_PRD_v1.7_Decision_Supplement.md。后者的明确调整优先。V2 规划不是当前实现范围。

## 当前范围

当前只执行 Phase 0 工程骨架，不实现 Agent、聊天业务、MCP、用户权限或业务数据库表。
沿用固定 Monorepo、React/TypeScript/Vite/Ant Design、Python 3.12/uv/FastAPI、PostgreSQL/Redis 技术栈。

## 执行与提交

- 按 0.1–0.10 顺序工作，一个任务一个逻辑提交；当前阶段内可以连续推进。
- 在 feat/phase-0-foundation 分支开发，不直接向 main 添加实现。
- 提交前执行当前已建立且适用的检查，检查 git status、git diff 和敏感文件。
- 提交使用英文 type/scope 和简体中文描述，例如 chore(repo): 初始化仓库。
- 不跳过失败检查，不虚构测试结果或远程地址，不写入密钥。
- 阶段完成后报告交付、命令、结果、提交 Hash 和限制，等待负责人验收再进入下一阶段。
- 未授权不推送、合并 main、创建发布 Tag 或部署到生产环境。

## 本地环境

使用 PowerShell 作为本地检查入口。远程 CI 与自动部署后置，不阻塞 Phase 0 本地验收。
Node.js 固定 24 LTS，Python 固定 3.12；不得为了现有环境静默更换技术基线。
Docker Compose 项目名为 eap-dev/eap-test/eap-prod，不使用 container_name。
