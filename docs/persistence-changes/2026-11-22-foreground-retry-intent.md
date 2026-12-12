---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-22-foreground-retry-intent

English | [中文](2026-11-22-foreground-retry-intent.zh.md)

## Summary

Adds optional foreground intent to RPC-origin user and manual continuation messages.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

Older records omit the field and keep the existing retry policy. Older readers can retain the additional source metadata without treating it as a new event or permission; this is not a downgrade guarantee.

<a id="verification"></a>
## Verification

Focused Session RPC, retry, cancellation, and Loader fixture tests pass without model calls.

<a id="dev-note"></a>
## Dev Note

None.
