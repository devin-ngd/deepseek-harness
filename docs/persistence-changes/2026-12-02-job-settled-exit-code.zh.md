---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-02-job-settled-exit-code

[English](2026-12-02-job-settled-exit-code.md) | 中文

## 概述

后台作业生产方报告进程退出码时，将其记录在终态事件中。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-02-job-settled-exit-code
baseline: false
changes:
  - root: "event:job/settled"
    previous: "2026-09-30-job-session-lifecycle"
    after: "7f0bd9abfe56524c9376ac4aa44b8ac681ce1f38360ea3db94ac6a0c463ca0dc"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新增字段在既有 job/settled 事件中可选。旧事件保留现有终态事实，缺少的退出码仍为未知。既有读取方消费相同事件，且不要求这个新字段。

<a id="verification"></a>
## 验证

Windows 聚焦 Vitest 覆盖活动工具和恢复后的会话，检查退出码 0、非零退出、取消以及原所有者和复制记录的访问限制。

<a id="dev-note"></a>
## 开发备注

无。
