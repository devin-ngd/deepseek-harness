---
kind: upgrade-guide
description: "Session 历史读取和目标重试参数校验改为报告带错误码的 HarnessError。"
---

# 按错误码处理历史读取和重试参数错误

[English](guide.md) | 中文

## 变更

Session 存储原先在历史页大小无效时抛出 `TypeError`，在区间反向或超出日志范围时抛出 `RangeError`。目标轮次驱动原先在重试延迟无效时也抛出 `RangeError`。现在这三种情况都抛出 `HarnessError`。只捕获原有类型的调用方会漏掉这些错误。

## 迁移

1. 处理 `readHistoryPages` 和 `readHistoryValues` 的异常时，检查 `HarnessError.code` 是否为 `SESSION_INVALID_PAGE_SIZE` 或 `SESSION_INVALID_HISTORY_RANGE`。继续单独处理格式错误的 `SessionLogOffset` 值。
2. 直接初始化目标轮次驱动时，按 `GOAL_INVALID_RETRY_DELAY` 处理无效的 `retryDelayMs`。
3. 分别传入零页大小、越过日志末尾的区间和负数重试延迟，确认各自进入对应的处理分支。继续抛出无关错误。
