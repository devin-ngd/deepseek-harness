/**
 * Desktop automatic notifier for one paired phone: follows authorized Sessions independently of the phone's transport,
 * folds attention events, and sends body-free Huawei Push Kit notifications. Listening survives peer close and desktop
 * background; it ends only on binding revocation, explicit stop, or unfollow. Nothing here reads message, question,
 * tool-argument, answer or failure text.
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionFollowFrame } from '../../src/upstream.ts'
import type { SessionId } from '../../src/protocol.ts'
import { AttentionProjection, type AttentionEvent } from './attention-events.ts'
import { ATTENTION_PUSH_CONTENT, sendSystemPush, type SystemPushContent, type SystemPushOutcome } from '../../src/system-push-send.ts'
import type { DeviceBinding } from '../../src/device-binding-protocol.ts'

/** One send decision; `held` means the event is waiting in its quiet window and `suppressed` names why nothing was sent. */
export type NotifyOutcome =
  | { readonly kind: 'accepted'; readonly sessionId: SessionId; readonly event: AttentionEvent['type'] }
  | { readonly kind: 'http'; readonly status: number; readonly sessionId: SessionId; readonly event: AttentionEvent['type'] }
  | { readonly kind: 'code'; readonly code: string; readonly sessionId: SessionId; readonly event: AttentionEvent['type'] }
  | { readonly kind: 'unconfirmed'; readonly sessionId: SessionId; readonly event: AttentionEvent['type'] }
  | { readonly kind: 'suppressed'; readonly reason: 'no-token' | 'no-sender' | 'unfollowed' | 'revoked' | 'stale-binding' | 'closed'; readonly sessionId: SessionId; readonly event: AttentionEvent['type'] }

/** Ports the notifier needs; the command owner supplies real services, tests supply fixed ones. */
export interface DeviceNotifierPorts {
  /** Canonical follow stream of one Session; the same source the paired transport uses. */
  follow(sessionId: SessionId, signal: AbortSignal): AsyncIterable<SessionFollowFrame>
  /** Whether the Session is still visible to the device catalog; an archived or deleted Session is unfollowed. */
  visible(sessionId: SessionId): Promise<boolean>
  /** Current registration; null when absent, revoked, or changed from the bound identity. */
  binding(): Promise<DeviceBinding | null>
  /** Stored Push Kit token under the current binding signature. */
  token(binding: DeviceBinding): Promise<string | null>
  /** Stored real sender coordinates; null until the operator configures them. */
  sender(): Promise<{ readonly projectId: string; readonly bearer: string } | null>
  /** Fetch-compatible transport for the shared Push Kit client. */
  send?: typeof fetch
  /** Quiet window before a completion is reported; a new turn inside it cancels the completion notice. */
  readonly settleMs: number
  /** Wait before reopening an interrupted follow; the reopen snapshot back-fills the gap above the stored cursor. */
  readonly reopenMs: number
  /** Back-fill budget after a follow reopen: records at or below the stored cursor are replays, above it are gaps. */
  readonly after?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
}

interface Followed { readonly projection: AttentionProjection; readonly controller: AbortController; done: Promise<void>; cursor: number }

/** One device's notification service; constructed per active binding and closed with it. */
export class DeviceNotifier {
  private readonly followed = new Map<SessionId, Followed>()
  private readonly outcomes: NotifyOutcome[] = []
  private readonly pending = new Set<Promise<void>>()
  private closed = false
  private readonly setTimer: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  /** @param ctx - desktop profile for structured logging only. @param ports - follow, validation and send ports; none is a listener or model. */
  constructor(private readonly ctx: Context, private readonly ports: DeviceNotifierPorts) {
    this.setTimer = ports.after ?? ((callback, ms) => { const timer = setTimeout(callback, ms); return timer })
  }
  /** @returns Session identifiers currently followed; each was authorized by the phone's own selection or the operator. */
  sessions(): readonly SessionId[] { return [...this.followed.keys()] }
  /** @returns a copy of every send decision since construction; identifiers and codes only. */
  history(): readonly NotifyOutcome[] { return [...this.outcomes] }
  /**
   * Add or re-arm a follow. Calling it again for a followed Session is a no-op, so a phone that re-selects the same
   * Session after a transport reconnect neither duplicates the listener nor replays old notices.
   * @param sessionId - visible Session the phone selected.
   */
  follow(sessionId: SessionId): void {
    if (this.closed || this.followed.has(sessionId)) return
    const controller = new AbortController()
    const projection = new AttentionProjection(sessionId, { ms: this.ports.settleMs, setTimer: this.setTimer, onHeld: events => { for (const event of events) void this.notify(sessionId, event) } })
    const entry: Followed = { projection, controller, cursor: -1, done: Promise.resolve() }
    entry.done = this.pump(sessionId, entry)
    this.followed.set(sessionId, entry)
    this.track(entry.done)
  }
  /** @param sessionId - Session to stop following; pending held completions are cancelled and nothing is sent for it afterwards. @returns whether the Session was followed. */
  unfollow(sessionId: SessionId): boolean {
    const entry = this.followed.get(sessionId); if (entry === undefined) return false
    this.followed.delete(sessionId); entry.controller.abort(); entry.projection.drain()
    return true
  }
  /** @returns after every follow, held ending and in-flight send settled; no further notice is sent. */
  async close(): Promise<void> {
    this.closed = true
    for (const [sessionId] of this.followed) this.unfollow(sessionId)
    const results = await Promise.allSettled([...this.pending])
    if (results.some(result => result.status === 'rejected')) throw new Error('device notifier cleanup failed')
  }
  private track(task: Promise<void>): void {
    this.pending.add(task)
    void task.catch(error => { this.ctx.logger('harmony-device').warn('Session follow ended: %s', error instanceof Error ? error.message.replace(/[\r\n]+/g, ' ').slice(0, 240) : 'non-Error failure') })
      .finally(() => this.pending.delete(task))
  }
  private async pump(sessionId: SessionId, entry: Followed): Promise<void> {
    try {
      for (;;) {
        try {
          for await (const frame of this.ports.follow(sessionId, entry.controller.signal)) {
            if (entry.controller.signal.aborted || this.followed.get(sessionId) !== entry) return
            if (frame.type === 'snapshot') {
              // The first opening primes state only; a reopen after an interruption back-fills the gap above the stored cursor.
              const openedAt = entry.cursor
              for (const record of frame.records) {
                if (openedAt >= 0 && record.event.seq > openedAt) for (const event of entry.projection.apply({ type: 'event', event: record.event })) void this.notify(sessionId, event)
                else if (openedAt < 0) {
                  entry.projection.apply({ type: 'event', event: record.event })
                  entry.projection.drain()
                }
                entry.cursor = Math.max(entry.cursor, record.event.seq)
              }
              continue
            }
            entry.cursor = Math.max(entry.cursor, frame.type === 'event' ? frame.event.seq : entry.cursor)
            for (const event of entry.projection.apply(frame)) void this.notify(sessionId, event)
          }
        } catch (error) {
          if (entry.controller.signal.aborted || this.followed.get(sessionId) !== entry) return
          this.ctx.logger('harmony-device').warn('Session follow interrupted: %s', error instanceof Error ? error.message.replace(/[\r\n]+/g, ' ').slice(0, 240) : 'non-Error failure')
        }
        // The stream ended without cancellation: the Session kept generating events while unobserved. Reopen after a short wait and back-fill.
        if (entry.controller.signal.aborted || this.followed.get(sessionId) !== entry) return
        await new Promise<void>(resolve => { const timer = setTimeout(resolve, this.ports.reopenMs); entry.controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true }) })
        if (entry.controller.signal.aborted || this.followed.get(sessionId) !== entry) return
        if (!await this.ports.visible(sessionId).catch(() => false)) { this.unfollow(sessionId); return }
      }
    } finally { this.projectionDrain(entry) }
  }
  private projectionDrain(entry: Followed): void { entry.projection.drain() }
  private async notify(sessionId: SessionId, event: AttentionEvent): Promise<void> {
    // Only actionable changes page the phone: a new request, a new question, or a terminal turn. Settlements stay in state.
    if (event.type !== 'permission.requested' && event.type !== 'question.requested' && event.type !== 'turn.ended') return
    const outcome = await this.deliver(sessionId, event).catch(error => {
      void error
      return { kind: 'unconfirmed' as const, sessionId, event: event.type }
    })
    this.outcomes.push(outcome)
    if (outcome.kind === 'http' || outcome.kind === 'code' || outcome.kind === 'unconfirmed') this.ctx.logger('harmony-device').warn('Push notification %s for %s', outcome.kind, event.type)
  }
  private async deliver(sessionId: SessionId, event: AttentionEvent): Promise<NotifyOutcome> {
    const suppressed = (reason: Extract<NotifyOutcome, { kind: 'suppressed' }>['reason']): NotifyOutcome => ({ kind: 'suppressed', reason, sessionId, event: event.type })
    if (this.closed || !this.followed.has(sessionId)) return suppressed('unfollowed')
    const binding = await this.ports.binding()
    if (binding === null || binding.revoked) return suppressed('revoked')
    if (this.closed || !this.followed.has(sessionId)) return suppressed('unfollowed')
    if (!await this.ports.visible(sessionId)) { this.unfollow(sessionId); return suppressed('unfollowed') }
    const token = await this.ports.token(binding)
    if (token === null) return suppressed('no-token')
    const sender = await this.ports.sender()
    if (sender === null) return suppressed('no-sender')
    if (this.closed || !this.followed.has(sessionId)) return suppressed('unfollowed')
    if (JSON.stringify(await this.ports.binding()) !== JSON.stringify(binding)) return suppressed('stale-binding')
    const content = contentOf(event), result: SystemPushOutcome = await sendSystemPush(sender, token, this.ports.send ?? fetch, { content, testMessage: false, sessionId })
    const base = { sessionId, event: event.type }
    switch (result.kind) {
      case 'accepted': return { kind: 'accepted', ...base }
      case 'http': return { kind: 'http', ...base, status: result.status }
      case 'code': return { kind: 'code', ...base, code: result.code }
      default: return { kind: 'unconfirmed', ...base }
    }
  }
}
/** @param event - attention change. @returns fixed body-free copy for the Push Kit notification; no Session text is read. */
function contentOf(event: AttentionEvent): SystemPushContent {
  switch (event.type) {
    case 'permission.requested': return ATTENTION_PUSH_CONTENT.permission(event.toolName)
    case 'question.requested': return ATTENTION_PUSH_CONTENT.question()
    case 'turn.ended': return ATTENTION_PUSH_CONTENT.ended(event.end.kind)
    default: return ATTENTION_PUSH_CONTENT.ended('forked')
  }
}
