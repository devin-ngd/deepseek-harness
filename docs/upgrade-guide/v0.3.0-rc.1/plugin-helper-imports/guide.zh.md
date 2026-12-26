---
kind: upgrade-guide
description: "更新离线回放、富块用量和会话标题的辅助接口导入。"
---

# 更新插件辅助接口的导入

[English](guide.md) | 中文

## 变更

插件主入口不再导出下列运行时辅助接口。仍从原入口导入的应用会在加载时失败。

## 迁移

1. 从 `@deepseek-ai/dsh-llm/offline-replay` 导入 `OfflineReplayCounter`，从 `@deepseek-ai/dsh-rich-inline/usage` 导入 `deriveRichTaskUsage`。
2. 从 `@deepseek-ai/dsh-session-title` 导入 `SessionTitleService`，将 `registerTitleSnapshotReader(ctx)` 改为 `await SessionTitleService.registerTitleSnapshotReader(ctx)`。继续使用原有的注册上下文。
3. 移除对 `@deepseek-ai/dsh-safe-external-research` 的 `ENTRY_GUIDANCE` 导入。插件在启用时自行注册提示。
4. 重新构建应用，加载受影响的插件，检查入口解析和标题读取。
