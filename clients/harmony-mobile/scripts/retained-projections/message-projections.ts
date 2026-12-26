/** Browser-safe source interpreters shared with the Host; callers retain immutable audit events. */
export { createRichSourceProjection } from './source-projection.ts'
export { createRichToolSourceProjection } from './tool-source-projection.ts'
export type { RichSourceDigest, RichSourceRef, RichSourceTarget } from './source-projection.ts'
export type { RichToolSourceTarget } from './tool-source-projection.ts'
import type { SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session/types'
import { richSourceDecisionSchema } from './source-projection.ts'
import { richToolDecisionSchema } from './tool-source-projection.ts'
/**
 * Find the earliest original record required by retained projection decisions.
 * @param events - retained immutable audit window.
 * @returns earliest required source record, or null without an offload; malformed decisions throw.
 */
export function richProjectionHistoryStart(events: readonly SessionEvent[]): SessionSeq | null {
  let first: SessionSeq | null = null
  for (const event of events) {
    const targets = (() => {
      if (event.type === 'rich-inline/source-offload') return richSourceDecisionSchema.parse(event.data).targets
      return event.type === 'rich-inline/tool-offload' ? richToolDecisionSchema.parse(event.data).targets : []
    })()
    for (const target of targets) if (first === null || target.seq < first) first = target.seq
  }
  return first
}
