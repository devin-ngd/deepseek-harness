---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-10-03-rich-inline-format-attribution

English | [中文](2026-10-03-rich-inline-format-attribution.zh.md)

## Summary

Adds rich-inline-format attribution to message sources that also support user-rpc principal attribution.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-10-03-rich-inline-format-attribution
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "1eab1934ecff42d2d409ae4603b4dd0c4b663af2e878496c143309e0b03747ae"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "b92c06862609dc67570c2a52111af3c4ae1509e1aca858753598f444d12f036d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "1fe5c1d51f3ec512419482b98f45e93b6928a392a7ad8d0afa225036411cc745"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "5afe70ae7310d376cae38bd42329661ca715a13f87384641e60b4a69ae3007c0"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Session format V4 is unchanged. Both reader directions preserve unknown attribution kinds and read complete message content. The user-rpc principal remains optional and absence retains owner semantics. Only the rich-inline plugin consumes rich-inline-format to count bounded correction attempts and deny business tools during formatting; the attribution grants no authority and changes no model roles. Existing records remain valid, and historical mounts do not enqueue corrections.

<a id="verification"></a>
## Verification

The focused rich-inline Host, validator and controller selection passed 56 tests, including real Gateway/RemoteAccess/Peer authorization and Session-to-mount checks. The rich-inline-source SDK replay passed with four fixed responses and zero real dispatches. Native GUI and mobile acceptance remain separate.

<a id="dev-note"></a>
## Dev Note

None.
