---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-02-job-settled-exit-code

English | [中文](2026-12-02-job-settled-exit-code.zh.md)

## Summary

Records a process exit code when the background job producer reports one.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

The field is optional in the existing job/settled event. Old records retain their existing terminal facts and an omitted code stays unknown. Existing readers consume the same event and do not require the new field.

<a id="verification"></a>
## Verification

Focused Windows Vitest runs exercised the live tool and its restored Session with exit code 0, nonzero exit and cancellation, and checked access for original owners and copied records.

<a id="dev-note"></a>
## Dev Note

None.
