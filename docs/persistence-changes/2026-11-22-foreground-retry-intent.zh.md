---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-22-foreground-retry-intent

[English](2026-11-22-foreground-retry-intent.md) | 中文

## 概述

为 RPC 用户消息和手动继续消息增加可选的前台意图。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-22-foreground-retry-intent
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-10-03-rich-inline-format-attribution"
    after: "3e958051a23c2dd44623379c48a48ac7e9dca593f7ed53c6df5d4e46a86a29a1"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-10-03-rich-inline-format-attribution"
    after: "b3d91bf5ddbf7243c363b416d777f693e33af61ca826dcb92f5aaf1a15f676b5"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-10-03-rich-inline-format-attribution"
    after: "8aa467e28251f14ed45bdae805bc91a1e1ecd81c832c976f793101f34b2dd85c"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-10-03-rich-inline-format-attribution"
    after: "b22269ee5e7ff30c9499408571080129d522bde15e3b22a87dd038e50be9f4b9"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

旧记录没有该字段时继续使用原重试策略。旧读取器可以保留额外的来源元数据，无须将其视为新事件或权限；这不保证降级兼容。

<a id="verification"></a>
## 验证

会话 RPC、重试、取消和 Loader 离线夹具的针对性测试通过，未调用模型。

<a id="dev-note"></a>
## 开发备注

无。
