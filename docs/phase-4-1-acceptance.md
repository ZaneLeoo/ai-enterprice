# Phase 4.1 知识库与文档元数据验收

更新：2026-11-07。对应原 PRD 4.1：建立知识库与文档元数据、文档版本、权限字段和对象存储路径映射；数据库迁移有回滚脚本。

## 交付

- 新增 `0011_knowledge_base_model` 迁移，建立 `knowledge_bases`、`knowledge_documents`、`knowledge_document_versions`、用户授权和角色授权表。
- 文档元数据包含媒体类型、大小、SHA-256、状态、访问级别、当前版本、错误信息、删除时间和服务端存储键。
- 存储键只由服务端根据租户、知识库、文档和版本生成，不使用用户文件名拼接路径；数据库拒绝绝对路径和 `..` 路径段。
- 新增管理员保护的 `/api/v1/admin/knowledge-bases` 元数据列表、创建、查询和更新接口。
- 文档类型合同预留 PDF、DOCX、TXT、Markdown；实际上传和解析留给 4.2，Embedding/pgvector 留给 4.3。

## 验证

```powershell
pnpm check
docker compose up -d --build api
pwsh -NoProfile -File scripts/verify-compose.ps1
```

后端知识库模型、媒体类型和存储键测试通过；全量检查和六服务验证通过。API 启动会自动应用 0011 迁移；`downgrade()` 按依赖顺序删除新增表。

## 边界

本任务没有接收文件、读取 PDF/DOCX、创建向量、调用 Embedding 服务或实现检索。原始文件的实际受控存储在 4.2 接入，知识库检索权限在 4.5 继续加固。
