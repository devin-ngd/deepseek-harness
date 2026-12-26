/** Desktop attention events for the paired phone: permission requests, questions and true turn endings, deduplicated and body-free. */
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { SessionId } from '@deepseek-ai/dsh-session'
import { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval/types'
import { deviceRemotePolicy } from '../desktop-plugin/src/device-policy.ts'
import { sourceComposition } from './source-composition.ts'
import * as Plugin from '../desktop-plugin/src/index.ts'
import type { AuthenticatedDeviceScope, AuthenticatedDeviceProvider } from '../desktop-plugin/src/admission.ts'
import { AttentionProjection, endReason } from '../desktop-plugin/src/attention-events.ts'
import { followProfile } from '../desktop-plugin/src/transport.ts'
import { id } from '../src/protocol.ts'
import { MOBILE_LINK_PROTOCOL } from '../src/link-protocol.ts'
import { PROFILE_RPC_CODEC } from '../src/profile-rpc-codec.ts'
import type { SessionFollowFrame, SessionWireEvent } from '../src/upstream.ts'

const desktopId = id<'mobile-desktop'>('attention-desktop'), deviceId = id<'mobile-device'>('attention-device')
const operations = ['task.submit', 'task.receipt', 'session.sync', 'session.cancel', 'rich.mount', 'rich.snapshot', 'rich.saveDraft', 'rich.invoke', 'rich.status', 'rich.dispose'] as const
function wire(seq: number, type: string, data: SessionWireEvent['data']): SessionWireEvent { return { type, seq, time: 0, data } }
function event(seq: number, type: string, data: SessionWireEvent['data']): SessionFollowFrame { return { type: 'event', event: wire(seq, type, data) } }
function snapshot(...records: SessionWireEvent[]): SessionFollowFrame { return { type: 'snapshot', header: { version: 1, id: SessionId('attention-unit'), createdAt: 0, isSeeded: false }, cursor: records.length - 1, records: records.map(event => ({ type: 'event', event })), hasMore: false, projections: { asOfSeq: records.length - 1, values: {} } } }
const askId = ApprovalRequestId

it('projection folds approvals, questions and turn endings once, with cancel and error told apart and no body text', () => {
  const projection = new AttentionProjection(SessionId('attention-unit'))
  expect(projection.apply(event(1, 'turn/start', { turn: 1 }))).toEqual([])
  expect(projection.apply(event(2, 'approval/asked', { id: 'perm-1', toolName: 'ops_bash', reason: 'SECRET reason text' }))).toEqual([{ type: 'permission.requested', key: 'perm-1', turn: 1, toolName: 'ops_bash' }])
  expect(projection.apply(event(2, 'approval/asked', { id: 'perm-1', toolName: 'ops_bash' }))).toEqual([])
  expect(projection.apply(event(3, 'tool/call', { turn: 1, step: 1, callId: ToolCallId('call-q'), name: 'ask_user_question', arguments: '{"questions":[{"question":"SECRET question text"}]}' }))).toEqual([{ type: 'question.requested', key: 'call-q', turn: 1 }])
  expect(projection.apply(event(4, 'tool/call', { turn: 1, step: 1, callId: ToolCallId('call-other'), name: 'read_file', arguments: '{"path":"SECRET path"}' }))).toEqual([])
  expect(projection.state()).toEqual({ pendingPermissions: ['perm-1'], pendingQuestions: ['call-q'], lastEnd: null })
  expect(projection.apply(event(5, 'tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: ToolCallId('call-q'), content: [{ type: 'text', text: 'SECRET answer' }] } }))).toEqual([{ type: 'question.settled', key: 'call-q', turn: 1, answered: true }])
  expect(projection.apply(event(6, 'approval/decided', { id: 'perm-1', outcome: 'allowed-once' }))).toEqual([{ type: 'permission.settled', key: 'perm-1', turn: 1, outcome: 'allowed-once' }])
  expect(projection.state()).toEqual({ pendingPermissions: [], pendingQuestions: [], lastEnd: null })
  // A user cancellation is a true terminal state, distinct from completion and from failure.
  expect(projection.apply(event(7, 'turn/end', { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } }))).toEqual([{ type: 'turn.ended', key: 't:1', turn: 1, end: { kind: 'cancelled', cause: 'user' } }])
  // Replaying the closer (even with a different reason) is deduplicated, never re-reported.
  expect(projection.apply(event(7, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))).toEqual([])
  // An unavailable answerer is reported as such, never as a grant.
  projection.apply(event(8, 'turn/start', { turn: 2 }))
  projection.apply(event(9, 'approval/asked', { id: 'perm-2', toolName: 'ops_bash' }))
  expect(projection.apply(event(10, 'approval/decided', { id: 'perm-2', outcome: 'unavailable' }))).toEqual([{ type: 'permission.settled', key: 'perm-2', turn: 2, outcome: 'unavailable' }])
  projection.apply(event(11, 'turn/start', { turn: 3 }))
  projection.apply(event(12, 'approval/asked', { id: 'perm-3', toolName: 'ops_bash' }))
  expect(projection.apply(event(13, 'turn/end', { turn: 3, reason: { kind: 'error', error: { message: 'SECRET failure detail', code: 'TOOL_ACTIVATION_FAILED' } } }))).toEqual([{ type: 'turn.ended', key: 't:3', turn: 3, end: { kind: 'error', code: 'TOOL_ACTIVATION_FAILED' } }])
  // The authoritative closer withdraws what the failed turn left pending.
  expect(projection.state()).toEqual({ pendingPermissions: [], pendingQuestions: [], lastEnd: { turn: 3, end: { kind: 'error', code: 'TOOL_ACTIVATION_FAILED' } } })
  const emitted = JSON.stringify([projection.state()])
  for (const secret of ['SECRET']) expect(emitted).not.toContain(secret)
})

it('turn ids may repeat across prompts; durable seq still reports each ending once', () => {
  const projection = new AttentionProjection(SessionId('attention-seq'))
  projection.apply(event(1, 'turn/start', { turn: 1 }))
  projection.apply(event(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))
  // Adjacent prompt reuses turn 1 at a later durable seq: it is a new ending, not a replay.
  projection.apply(event(3, 'turn/start', { turn: 1 }))
  expect(projection.apply(event(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))).toEqual([{ type: 'turn.ended', key: 't:1', turn: 1, end: { kind: 'completed' } }])
  // Duplicate delivery of the same durable event is swallowed.
  expect(projection.apply(event(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))).toEqual([])
  // A snapshot replayed after those events primes nothing twice and emits nothing.
  expect(projection.apply(snapshot(wire(1, 'turn/start', { turn: 1 }), wire(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } })))).toEqual([])
})

it('a completion held in the quiet window is cancelled by an automatic continuation, and released otherwise', () => {
  const timers = new Set<() => void>()
  const held: unknown[] = []
  const settle = { ms: 8000, setTimer: (callback: () => void) => { timers.add(callback)
    const timer = setTimeout(callback, 8000)
    clearTimeout(timer)
    return timer }, onHeld: (events: unknown) => { held.push(events) } }
  // Goal auto-continue: completion then an immediate next turn reports nothing for the intermediate round.
  const continuing = new AttentionProjection(SessionId('attention-goal'), settle)
  continuing.apply(event(1, 'turn/start', { turn: 1 }))
  expect(continuing.apply(event(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))).toEqual([])
  continuing.apply(event(3, 'turn/start', { turn: 2 }))
  expect(held).toEqual([])
  continuing.drain()
  expect(held).toEqual([])
  // Final round: the window expires without a new turn and exactly one completion is released.
  const final = new AttentionProjection(SessionId('attention-goal'), settle)
  final.apply(event(1, 'turn/start', { turn: 1 }))
  expect(final.apply(event(2, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))).toEqual([])
  for (const timer of [...timers]) timer()
  expect(held).toEqual([[{ type: 'turn.ended', key: 't:1', turn: 1, end: { kind: 'completed' } }]])
  // Errors are never held; they notify immediately.
  const failing = new AttentionProjection(SessionId('attention-goal'), settle)
  failing.apply(event(1, 'turn/start', { turn: 1 }))
  expect(failing.apply(event(2, 'turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'SECRET', code: 'LLM_FAILED' } } }))).toEqual([{ type: 'turn.ended', key: 't:1', turn: 1, end: { kind: 'error', code: 'LLM_FAILED' } }])
})

it('snapshot history primes deduplication and the open turn without emitting, and unknown endings never report completion', () => {
  const projection = new AttentionProjection(SessionId('attention-unit'))
  const history = snapshot(wire(0, 'turn/start', { turn: 4 }), wire(1, 'approval/asked', { id: 'old', toolName: 'ops_bash' }), wire(2, 'approval/decided', { id: 'old', outcome: 'rejected' }))
  expect(projection.apply(history)).toEqual([])
  expect(projection.state()).toEqual({ pendingPermissions: [], pendingQuestions: [], lastEnd: null })
  // Replaying the same events live after the snapshot emits nothing; the open turn came from history.
  expect(projection.apply(event(1, 'approval/asked', { id: 'old', toolName: 'ops_bash' }))).toEqual([])
  expect(projection.apply(event(3, 'approval/asked', { id: 'new', toolName: 'ops_bash' }))).toEqual([{ type: 'permission.requested', key: 'new', turn: 4, toolName: 'ops_bash' }])
  expect(endReason({ kind: 'completed' })).toEqual({ kind: 'completed' })
  expect(endReason({ kind: 'aborted', reason: { kind: 'hook', reason: 'x' } })).toEqual({ kind: 'cancelled', cause: 'hook' })
  expect(endReason({ kind: 'aborted', reason: { kind: 'mystery' } })).toEqual({ kind: 'cancelled', cause: 'other' })
  expect(endReason({ kind: 'blocked' })).toEqual({ kind: 'blocked' })
  expect(endReason({ kind: 'max-tokens' })).toEqual({ kind: 'max-tokens' })
  expect(endReason({ kind: 'interrupted' })).toEqual({ kind: 'interrupted' })
  expect(endReason({ kind: 'future-reason' })).toEqual({ kind: 'error', code: 'UNKNOWN' })
  expect(endReason(undefined)).toEqual({ kind: 'error', code: 'UNKNOWN' })
})

async function composition(label: string) {
  const parent = process.env.DSH_HARMONY_INTEGRATION_WORLD
  if (parent === undefined) throw new Error('Isolated attention launcher required')
  const world = join(parent, label); await mkdir(world, { recursive: true })
  const ctx = await sourceComposition(world)
  return { ctx, world }
}
async function devices(ctx: Awaited<ReturnType<typeof sourceComposition>>) {
  const grants = new Map<PeerScope, AuthenticatedDeviceScope>(), callbacks = new Set<(deviceId: AuthenticatedDeviceScope['deviceId']) => Promise<void>>()
  const provider: AuthenticatedDeviceProvider = { current: peer => grants.get(peer), onRevoke: callback => { callbacks.add(callback); return () => { callbacks.delete(callback) } } }
  ctx.provide('harmonyAuthenticatedDevices', provider)
  const peer = ctx.connection.createPeer({ principal: { kind: 'harmony-device', desktopId, deviceId, epoch: 1 }, interactions: 'none' })
  ctx.remoteAccess.registerPolicy('harmony-device', deviceRemotePolicy(principal => { for (const [candidate, grant] of grants) if (candidate.principal === principal && !candidate.signal.aborted) return grant; return undefined }, Date.now))
  ctx.effect(() => () => peer.dispose())
  return { peer, grants, revoke: async () => {
    const grant = grants.get(peer); if (grant === undefined) throw new Error('Synthetic device scope missing')
    grants.delete(peer); await Promise.all([...callbacks].map(callback => callback(grant.deviceId)))
  }, callbacks }
}
function scope(sessionId: ReturnType<typeof SessionId>): AuthenticatedDeviceScope { return { desktopId, deviceId, epoch: 1, sessions: [sessionId], operations, expiresAt: Date.now() + 60000, revoked: false } }
function sender(desktopId: string) {
  let command = 0
  const argument = (operation: string, payload: unknown) => ({ version: PROFILE_RPC_CODEC, packet: JSON.stringify({ protocol: MOBILE_LINK_PROTOCOL, desktopId, deviceId, grantEpoch: 1, commandId: 'attention-' + ++command, expiresAt: Date.now() + 30000, operation, payload }) })
  return { argument }
}

it('production plugin emits live attention notices only after the paired subscription opened, emits nothing before readiness or after revocation, and leaks no body text', async () => {
  const { ctx, world } = await composition('attention-production')
  let plugin: ReturnType<typeof ctx.plugin> | undefined
  try {
    const identity = await devices(ctx), sessionId = SessionId('attention-session')
    await ctx.sessionController.create({ sessionId, cwd: world })
    identity.grants.set(identity.peer, scope(sessionId))
    plugin = ctx.plugin(Plugin, { enabled: true, desktopId, profileId: 'attention-profile', journalMode: 'create' }); await plugin
    const desktop = ctx.harmonyDesktop
    const notices: unknown[] = [], stop = desktop.onAttention(notice => { notices.push(notice) })
    const session = ctx.sessions.get(sessionId)!
    // Before any paired follow opens the Session: state is null and nothing is emitted.
    session.append('turn/start', { turn: 1 })
    session.append('approval/asked', { id: askId('before-ready'), toolName: 'ops_bash' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(desktop.attentionState(sessionId)).toBeNull(); expect(notices).toEqual([])
    const phone = sender(desktopId), controller = new AbortController()
    const source = await followProfile(ctx, identity.peer, { argument: phone.argument('session.sync', { sessionId, afterSeq: -1 }), resume: { instance: null, relayCursor: -1 } }, controller.signal)
    const iterator = source[Symbol.asyncIterator]()
    await iterator.next()
    // The snapshot carried the earlier events: they are state now, not live notices.
    expect(desktop.attentionState(sessionId)).toEqual({ pendingPermissions: ['before-ready'], pendingQuestions: [], lastEnd: null })
    expect(notices).toEqual([])
    session.append('approval/asked', { id: askId('live-1'), toolName: 'ops_bash', reason: 'SECRET live reason' })
    session.append('tool/call', { turn: 1, step: 1, callId: ToolCallId('live-q'), name: 'ask_user_question', arguments: '{"questions":[{"question":"SECRET live question"}]}' })
    const toolCall = session.snapshotEvents().find(event => event.type === 'tool/call')
    if (toolCall === undefined) throw new Error('Synthetic tool call missing')
    session.append('tool/result', { turn: 1, step: 1, message: { id: MessageId('live-q-result'), role: 'tool', source: { kind: 'tool', callId: ToolCallId('live-q') }, toolCallId: ToolCallId('live-q'), content: [{ type: 'text', text: 'SECRET live answer' }] } }, { surfaceOp: 'append', sourceEventSeqs: [toolCall.seq] })
    session.append('approval/decided', { id: askId('live-1'), outcome: 'rejected' })
    session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'SECRET live failure', code: 'TOOL_ACTIVATION_FAILED' } } })
    await vi.waitFor(() => { if (notices.length !== 5) throw new Error('expected five notices, saw ' + notices.length) })
    expect(notices).toEqual([
      { sessionId, event: { type: 'permission.requested', key: 'live-1', turn: 1, toolName: 'ops_bash' } },
      { sessionId, event: { type: 'question.requested', key: 'live-q', turn: 1 } },
      { sessionId, event: { type: 'question.settled', key: 'live-q', turn: 1, answered: true } },
      { sessionId, event: { type: 'permission.settled', key: 'live-1', turn: 1, outcome: 'rejected' } },
      { sessionId, event: { type: 'turn.ended', key: 't:1', turn: 1, end: { kind: 'error', code: 'TOOL_ACTIVATION_FAILED' } } },
    ])
    expect(JSON.stringify(notices)).not.toContain('SECRET')
    expect(desktop.attentionState(sessionId)).toEqual({ pendingPermissions: [], pendingQuestions: [], lastEnd: { turn: 1, end: { kind: 'error', code: 'TOOL_ACTIVATION_FAILED' } } })
    // Revocation closes the peer runtime; later events reach no listener and state is withdrawn.
    await identity.revoke()
    await vi.waitFor(() => { if (desktop.attentionState(sessionId) !== null) throw new Error('state still exposed after revoke') })
    session.append('turn/start', { turn: 2 }); session.append('approval/asked', { id: askId('after-revoke'), toolName: 'ops_bash' })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(notices).toHaveLength(5)
    stop(); controller.abort(); await iterator.return?.()
    await plugin.dispose(); plugin = undefined
    expect(identity.callbacks.size).toBe(0); expect(ctx.llm.getOfflineReplayCounts().realCalls).toBe(0)
  } finally { await plugin?.dispose(); await ctx.fiber.dispose() }
}, 30000)
