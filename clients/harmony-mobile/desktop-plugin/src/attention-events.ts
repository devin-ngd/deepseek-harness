/** Body-free desktop attention projection for the paired phone: permission requests, questions and true turn endings. */
import type { SessionFollowFrame, SessionWireEvent, JsonValue } from '../../src/upstream.ts'
import type { SessionId } from '../../src/protocol.ts'

/** Tool whose `tool/call` opens a human question; its `arguments` carry the question text and are never read here. */
export const ASK_USER_QUESTION_TOOL = 'ask_user_question'

/** Terminal `turn/end` classification; cancellation and failure are distinct kinds. */
export type AttentionEnd =
  | { readonly kind: 'completed' }
  | { readonly kind: 'cancelled'; readonly cause: 'user' | 'parent' | 'hook' | 'disposed' | 'legacy' | 'other' }
  | { readonly kind: 'error'; readonly code: string }
  | { readonly kind: 'blocked' }
  | { readonly kind: 'max-tokens' }
  | { readonly kind: 'interrupted' }
  | { readonly kind: 'forked' }

/** One change first observed by this projection; `key` is stable per request or turn so a consumer deduplicates across resume. */
export type AttentionEvent =
  | { readonly type: 'permission.requested'; readonly key: string; readonly turn: number; readonly toolName: string }
  | { readonly type: 'permission.settled'; readonly key: string; readonly turn: number; readonly outcome: string }
  | { readonly type: 'question.requested'; readonly key: string; readonly turn: number }
  | { readonly type: 'question.settled'; readonly key: string; readonly turn: number; readonly answered: boolean }
  | { readonly type: 'turn.ended'; readonly key: string; readonly turn: number; readonly end: AttentionEnd }

/** Quiet window after a completion; a `turn/start` inside it cancels the held ending. */
export interface AttentionSettle {
  readonly ms: number
  /** Timer source; tests inject a manual one. */
  readonly setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  /** Receives the ending once the window passed without a new turn. */
  readonly onHeld: (events: readonly AttentionEvent[]) => void
}

/** Deduplicated state one Session exposes to the paired transport; no message, question or tool-argument text leaves the desktop. */
export interface AttentionState {
  /** Permission request identifiers still awaiting a decision. */
  readonly pendingPermissions: readonly string[]
  /** Question call identifiers still awaiting an answer. */
  readonly pendingQuestions: readonly string[]
  /** Last true terminal state of the Session; null before the first observed ending. */
  readonly lastEnd: { readonly turn: number; readonly end: AttentionEnd } | null
}

/** Session-scoped attention fold over the canonical follow stream; each request, settlement or turn ending is emitted once.
 * Deduplication is by durable `seq` (the log position), never by `turn`: adjacent prompts may reuse a turn number, and a replayed frame, snapshot record or duplicate delivery at or below the high-water mark emits nothing. */
export class AttentionProjection {
  private readonly permissions = new Set<string>()
  private readonly questions = new Set<string>()
  private lastEnd: AttentionState['lastEnd'] = null
  private openTurn: number | null = null
  private lastSeq = -1
  private held: { readonly event: AttentionEvent; readonly timer: ReturnType<typeof setTimeout> } | null = null
  /** @param owner - Session this projection belongs to. @param settle - optional quiet window; when set, a `turn.ended` completion is held and discarded if a new `turn/start` arrives first, so a goal that auto-continues is not reported as whole-target completion each round. `onHeld` receives the released ending from the timer. */
  constructor(readonly owner: SessionId, private readonly settle?: AttentionSettle) {}

  /** @returns current deduplicated state. */
  state(): AttentionState {
    return { pendingPermissions: [...this.permissions], pendingQuestions: [...this.questions], lastEnd: this.lastEnd }
  }

  /** @returns the last durable seq this projection consumed; a consumer stores it to back-fill after a reconnect. */
  cursor(): number { return this.lastSeq }

  /**
   * Fold one canonical follow frame.
   * @param frame - a frame from the Session follow stream; a snapshot's records prime state and emit nothing.
   * @returns events first observed by this projection from a live frame, in log order; empty for snapshots, non-attention or already-seen events. A held ending is delivered later through `flush()` or `drain()`.
   */
  apply(frame: SessionFollowFrame): readonly AttentionEvent[] {
    // Snapshot history primes deduplication and the open turn only; it is state, never a live notice.
    if (frame.type === 'snapshot') { for (const record of frame.records) this.event(record.event); return [] }
    if (frame.type === 'event') return this.event(frame.event)
    return []
  }

  /** @returns a held ending once its quiet window has passed, or empty; callers invoke this from the settle timer. */
  flush(): readonly AttentionEvent[] {
    const held = this.held; this.held = null
    return held === null ? [] : [held.event]
  }

  /** @returns after a pending held ending is cancelled; closing a projection never reports a completion it cannot confirm. */
  drain(): void { if (this.held !== null) { clearTimeout(this.held.timer); this.held = null } }

  private event(event: SessionWireEvent): readonly AttentionEvent[] {
    // Durable seq is the identity: anything at or below the high-water mark is a replay.
    if (event.seq <= this.lastSeq) return []
    this.lastSeq = event.seq
    const data = object(event.data)
    switch (event.type) {
      case 'turn/start': { const turn = number(data.turn); if (turn !== null) this.openTurn = turn; this.drain(); return [] }
      case 'turn/end': return this.turnEnd(data)
      case 'approval/asked': {
        const key = text(data.id)
        if (key === null || this.permissions.has(key)) return []
        this.permissions.add(key)
        return [{ type: 'permission.requested', key, turn: this.turn(), toolName: text(data.toolName) ?? '' }]
      }
      case 'approval/decided': {
        const key = text(data.id)
        if (key === null || !this.permissions.delete(key)) return []
        return [{ type: 'permission.settled', key, turn: this.turn(), outcome: text(object(data.outcome).kind) ?? text(data.outcome) ?? 'unavailable' }]
      }
      case 'tool/call': {
        if (data.name !== ASK_USER_QUESTION_TOOL) return []
        const key = text(data.callId)
        if (key === null || this.questions.has(key)) return []
        this.questions.add(key)
        return [{ type: 'question.requested', key, turn: this.turn() }]
      }
      case 'tool/result': {
        const key = text(object(data.message).toolCallId)
        if (key === null || !this.questions.delete(key)) return []
        return [{ type: 'question.settled', key, turn: this.turn(), answered: object(data.message).isError !== true }]
      }
      default: return []
    }
  }

  private turnEnd(data: Record<string, JsonValue>): readonly AttentionEvent[] {
    const turn = number(data.turn) ?? 0, key = 't:' + turn
    const end = endReason(data.reason)
    this.lastEnd = { turn, end }; this.openTurn = null
    // The authoritative closer withdraws whatever that turn left pending.
    this.permissions.clear(); this.questions.clear()
    const event: AttentionEvent = { type: 'turn.ended', key, turn, end }
    // Only a completion can be followed by an automatic continuation; cancel, error, block and interruption are final at once.
    if (this.settle === undefined || end.kind !== 'completed') return [event]
    this.drain()
    const set = this.settle.setTimer ?? setTimeout
    const timer = set(() => { const held = this.flush(); if (held.length > 0) this.settle?.onHeld(held) }, this.settle.ms)
    this.held = { event, timer }
    return []
  }

  private turn(): number { return this.openTurn ?? 0 }
}

/** @param value - wire JSON. @returns the record view, or an empty record for non-objects. */
export function object(value: JsonValue | undefined): Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
}
function text(value: JsonValue | undefined): string | null { return typeof value === 'string' ? value : null }
function number(value: JsonValue | undefined): number | null { return typeof value === 'number' && Number.isSafeInteger(value) ? value : null }

/** @param reason - `turn/end` reason from the Session log. @returns the terminal classification; an unknown reason reports as an error, never as completion. */
export function endReason(reason: JsonValue | undefined): AttentionEnd {
  const data = object(reason)
  switch (data.kind) {
    case 'completed': return { kind: 'completed' }
    case 'aborted': {
      const cause = text(object(data.reason).kind)
      return { kind: 'cancelled', cause: cause === 'user' || cause === 'parent' || cause === 'hook' || cause === 'disposed' || cause === 'legacy' ? cause : 'other' }
    }
    case 'blocked': return { kind: 'blocked' }
    case 'max-tokens': return { kind: 'max-tokens' }
    case 'interrupted': return { kind: 'interrupted' }
    case 'forked': return { kind: 'forked' }
    default: return { kind: 'error', code: text(object(data.error).code) ?? 'UNKNOWN' }
  }
}
