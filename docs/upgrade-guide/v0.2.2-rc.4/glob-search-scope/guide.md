---
kind: upgrade-guide
description: "The default glob scope skips common generated directories."
---

# Glob search scope

English | [中文](guide.zh.md)

## Change

`glob` formerly included generated directories and excluded version-control stores. Its default `standard` scope now skips both. An explicit `all` scope includes both. A search that finds matches despite path I/O errors now returns those matches with an incomplete-search warning.

## Migration

1. Add `"scope":"all"` to tool calls that need generated or version-control paths. Use a narrow `path` for targeted searches.
2. Check consumers that need exhaustive results. If the canonical result contains `warning`, use a narrower readable root before treating the results as complete.
