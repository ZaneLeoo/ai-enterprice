# 企好AI 品牌 Logo 单源管理

本目录中的 `logo.png` 是全仓唯一品牌图标主源文件（建议 `1024×1024` 或 `512×512` 透明底 PNG，非正方形也会自动居中适配不拉伸）。

## 更换 Logo 步骤

1. 替换 `assets/brand/logo.png`。
2. 在仓库根目录执行：

```powershell
pnpm brand:sync
```

该命令会自动从 `assets/brand/logo.png` 同步生成以下全部派生图标：

- `apps/chat/public/brand-mark.png`（`256×256`）
- `apps/chat/public/favicon.png`（`64×64`）
- `apps/admin/public/brand-mark.png`（`256×256`）
- `apps/admin/public/favicon.png`（`64×64`）
- `apps/desktop/assets/icon.png`（`256×256`）
- `apps/desktop/assets/icon.ico`（`16/24/32/48/64/128/256` 多分辨率 Windows 图标）

`pnpm check` 会自动运行 `pnpm brand:check`，确保所有子应用图标与 `assets/brand/logo.png` 始终保持一致。
