---
kind: upgrade-guide
description: "Update imports for offline replay, rich usage and Session title readers."
---

# Update plugin helper imports

English | [中文](guide.zh.md)

## Change

Plugin entry points no longer export these runtime helpers. Applications that import them from the old locations fail to load.

## Migration

1. Import `OfflineReplayCounter` from `@deepseek-ai/dsh-llm/offline-replay` and `deriveRichTaskUsage` from `@deepseek-ai/dsh-rich-inline/usage`.
2. Import `SessionTitleService` from `@deepseek-ai/dsh-session-title`. Replace `registerTitleSnapshotReader(ctx)` with `await SessionTitleService.registerTitleSnapshotReader(ctx)` using the same registration context.
3. Remove imports of `ENTRY_GUIDANCE` from `@deepseek-ai/dsh-safe-external-research`. The plugin registers its guidance when enabled.
4. Rebuild the application and load the affected plugins to check module resolution and title reads.
