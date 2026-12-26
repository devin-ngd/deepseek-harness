---
kind: upgrade-guide
description: "Session history and goal retry validation now report coded HarnessError instances."
---

# Handle history and retry validation by error code

English | [中文](guide.zh.md)

## Change

The Session store used to throw `TypeError` for an invalid history page size and `RangeError` for a reversed or out-of-log range. The goal round driver also used `RangeError` for an invalid retry delay. These failures now use `HarnessError`. Callers that catch only the former classes will miss them.

## Migration

1. In handlers for `readHistoryPages` and `readHistoryValues`, check `HarnessError.code` for `SESSION_INVALID_PAGE_SIZE` or `SESSION_INVALID_HISTORY_RANGE`. Keep separate handling for malformed `SessionLogOffset` values.
2. In code that initializes the goal round driver directly, handle `GOAL_INVALID_RETRY_DELAY` for an invalid `retryDelayMs`.
3. Verify that a zero page size, a range past the log end and a negative retry delay reach their respective handlers. Rethrow unrelated failures.
