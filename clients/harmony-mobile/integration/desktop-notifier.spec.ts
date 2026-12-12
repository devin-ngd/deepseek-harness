/** Offline automatic notifier: seq-based dedup, disconnect back-fill, duplicate delivery, suppression and formal push. No device, network, credentials file or real Push Kit is used. */
import { expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { desktopKey, phoneKey } from './phase39-fixture.ts'
import { p256CredentialId } from './p256-public.ts'
import { deviceBindingBytes, deviceBindingSchema, type DeviceBinding } from '../src/device-binding-protocol.ts'
import { deviceGrantOperations } from '../src/device-operations.ts'
import { DeviceNotifier, type DeviceNotifierPorts, type NotifyOutcome } from '../desktop-plugin/src/device-notifier.ts'
import { id } from '../src/protocol.ts'
import type { SessionFollowFrame, SessionWireEvent } from '../src/upstream.ts'

const token = 'AQAA-default-push-token-0123456789abcdef'
const sender = { projectId: '123456789', bearer: 'fixture-service-account' }
const sessionId = id<'SessionId'>('notifier-session')

async function binding(overrides: Partial<DeviceBinding> = {}): Promise<DeviceBinding> {
  const body = { schema: 'harmony-device-binding/1' as const, bindingId: 'notifier-binding', desktopId: 'notifier-desktop', profileId: 'desktop' as const, deviceId: 'notifier-phone',
    identityAlias: 'notifier-original-phone', desktopPublicSpki: desktopKey.publicSpki, phonePublicSpki: phoneKey.publicSpki,
    desktopCredentialId: p256CredentialId(desktopKey.publicSpki), credentialId: p256CredentialId(phoneKey.publicSpki), audience: 'relay.example',
    scope: { kind: 'all-visible-sessions' as const, profileId: 'desktop' as const }, operations: [...deviceGrantOperations], epoch: 1, createdAt: 1, revoked: false, ...overrides }
  const signature = (await desktopKey.sign(deviceBindingBytes(body))).toString('base64url')
  return deviceBindingSchema.parse({ ...body, signature })
}
function wire(seq: number, type: string, data: SessionWireEvent['data']): SessionWireEvent { return { type, seq, time: 0, data } }
function live(seq: number, type: string, data: SessionWireEvent['data']): SessionFollowFrame { return { type: 'event', event: wire(seq, type, data) } }
function snap(...records: SessionWireEvent[]): SessionFollowFrame { return { type: 'snapshot', header: { version: 1, id: sessionId, createdAt: 0, isSeeded: false }, cursor: records.length - 1, records: records.map(event => ({ type: 'event' as const, event })), hasMore: false, projections: { asOfSeq: records.length - 1, values: {} } } }

interface PushCall { readonly url: string; readonly body: { payload: { notification: { category: string; title: string; body: string; clickAction?: { actionType: number } } }; target: { token: string[] }; pushOptions: { testMessage: boolean; ttl: number } } }
interface World {
  notifier: DeviceNotifier
  calls: PushCall[]
  state: { bound: DeviceBinding | null; token: string | null; sender: typeof sender | null; visible: boolean }
  /** Queue one frame onto the currently open follow stream. */
  push(frame: SessionFollowFrame): Promise<void>
  /** End the current follow stream (transport loss); the notifier reopens and back-fills. */
  drop(): Promise<void>
  /** Frames served by the next (re)opened follow stream before it goes live. */
  reopen: SessionFollowFrame[]
}
async function world(overrides: Partial<{ bound: DeviceBinding | null; token: string | null; send: typeof sender | null }> = {}): Promise<World> {
  const bound = 'bound' in overrides ? overrides.bound ?? null : await binding()
  const state = { bound, token: 'token' in overrides ? overrides.token ?? null : token, sender: 'send' in overrides ? overrides.send ?? null : sender, visible: true }
  const calls: PushCall[] = [], frames: SessionFollowFrame[] = [], reopen: SessionFollowFrame[] = [], watchers = new Set<() => void>()
  let dropped = false
  const ports: DeviceNotifierPorts = {
    follow: async function* (_id, signal) {
      let index = 0
      const staged = reopen.splice(0)
      for (const frame of staged) { if (signal.aborted) return; yield frame }
      while (!signal.aborted) {
        if (index < frames.length) { yield frames[index++]!; continue }
        if (dropped) { dropped = false; return } // transport loss: the stream ends and the notifier reopens
        await new Promise<void>(resolve => {
          const watcher = () => resolve()
          watchers.add(watcher)
          setTimeout(() => { watchers.delete(watcher); resolve() }, 20)
        })
      }
    },
    visible: async () => state.visible,
    binding: async () => state.bound,
    token: async () => state.token,
    sender: async () => state.sender,
    send: (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify({ code: '80000000' }), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch,
    settleMs: 50,
    reopenMs: 1000,
  }
  const notifier = new DeviceNotifier(new Context(), ports)
  const push = async (frame: SessionFollowFrame) => { frames.push(frame); for (const watcher of [...watchers]) watcher(); await drain() }
  const drop = async () => { dropped = true; frames.length = 0; for (const watcher of [...watchers]) watcher(); await drain() }
  return { notifier, calls, state, push, drop, reopen }
}
/** @returns after queued follow and send callbacks; no real timer delay. */
async function drain(): Promise<void> { for (let n = 0; n < 16; n++) await new Promise<void>(resolve => setImmediate(resolve)) }

it('a live permission request is pushed formally with fixed body-free copy to the Huawei V3 endpoint', async () => {
  const { notifier, calls, push } = await world()
  notifier.follow(sessionId)
  await push(live(0, 'turn/start', { turn: 1 }))
  await push(live(1, 'approval/asked', { id: 'perm-live', toolName: 'ops_bash', reason: 'SECRET reason text' }))
  await drain()
  expect(calls).toHaveLength(1)
  expect(calls[0]!.url).toBe('https://push-api.cloud.huawei.com/v3/123456789/messages:send')
  expect(calls[0]!.body.target).toEqual({ token: [token] })
  expect(calls[0]!.body.pushOptions).toEqual({ testMessage: false, ttl: 300 })
  expect(calls[0]!.body.payload.notification).toEqual({ category: 'WORK', title: 'DSH 需要授权', body: '工具 ops_bash 等待授权，点击返回 DSH。', foregroundShow: false, clickAction: { actionType: 1, uri: `dsh-attention://session/${sessionId}` } })
  expect(JSON.stringify(calls)).not.toContain('SECRET')
  await notifier.close()
})

it('a historical completion at the end of the initial snapshot does not start a notification timer', async () => {
  const { notifier, calls, push } = await world()
  try {
    notifier.follow(sessionId)
    await push(snap(wire(0, 'turn/start', { turn: 1 }), wire(1, 'turn/end', { turn: 1, reason: { kind: 'completed' } })))
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(calls).toHaveLength(0)
  } finally {
    await notifier.close()
  }
})

it('the first opening snapshot primes without notifying; a reconnect back-fills the gap once and duplicate delivery is swallowed', async () => {
  const { notifier, calls, push, drop, reopen } = await world()
  notifier.follow(sessionId)
  // First opening: history is state, not a live notice.
  await push(snap(wire(0, 'turn/start', { turn: 1 }), wire(1, 'approval/asked', { id: 'before', toolName: 'ops_bash' }), wire(2, 'approval/decided', { id: 'before', outcome: 'rejected' })))
  await drain()
  expect(calls).toHaveLength(0)
  // A live question pages the phone.
  await push(live(3, 'tool/call', { turn: 1, step: 1, callId: 'q-1', name: 'ask_user_question', arguments: 'SECRET question' }))
  await drain()
  expect(calls).toHaveLength(1)
  // Transport loss while the turn ended unobserved; the reopen snapshot carries the gap at seq 4..5.
  reopen.push(snap(wire(0, 'turn/start', { turn: 1 }), wire(1, 'approval/asked', { id: 'before', toolName: 'ops_bash' }), wire(2, 'approval/decided', { id: 'before', outcome: 'rejected' }), wire(3, 'tool/call', { turn: 1, step: 1, callId: 'q-1', name: 'ask_user_question', arguments: 'x' }), wire(4, 'tool/result', { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'q-1', content: [] } }), wire(5, 'turn/end', { turn: 1, reason: { kind: 'completed' } })))
  await drop()
  await new Promise(resolve => setTimeout(resolve, 1300)) // reopen wait
  await new Promise(resolve => setTimeout(resolve, 120)) // quiet window for the held completion
  await drain()
  // Exactly one completion was back-filled; seq 0..4 were replays or non-paging settlements.
  expect(calls).toHaveLength(2)
  expect(calls[1]!.body.payload.notification.title).toBe('DSH 任务已完成')
  // Duplicate delivery of already-seen events pages nothing.
  await push(live(5, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))
  await push(live(3, 'tool/call', { turn: 1, step: 1, callId: 'q-1', name: 'ask_user_question', arguments: 'x' }))
  await drain()
  expect(calls).toHaveLength(2)
  await notifier.close()
})

it('revoking the binding or unfollowing stops every later notice, including a held completion', async () => {
  const { notifier, calls, state, push } = await world()
  notifier.follow(sessionId)
  await push(live(0, 'turn/start', { turn: 1 }))
  await push(live(1, 'turn/end', { turn: 1, reason: { kind: 'completed' } })) // held in the quiet window
  state.bound = await binding({ revoked: true })
  await new Promise(resolve => setTimeout(resolve, 120)) // past the quiet window
  await drain()
  expect(calls).toHaveLength(0)
  expect(notifier.history().some(outcome => outcome.kind === 'suppressed' && outcome.reason === 'revoked')).toBe(true)
  await notifier.close()
})

it('no token or no sender suppresses the notice without throwing', async () => {
  const noToken = await world({ token: null })
  noToken.notifier.follow(sessionId)
  await noToken.push(live(0, 'turn/start', { turn: 1 }))
  await noToken.push(live(1, 'approval/asked', { id: 'p', toolName: 'ops_bash' }))
  await drain()
  expect(noToken.calls).toHaveLength(0)
  expect(noToken.notifier.history().map(outcome => outcome.kind === 'suppressed' ? outcome.reason : outcome.kind)).toEqual(['no-token'])
  await noToken.notifier.close()

  const noSender = await world({ send: null })
  noSender.notifier.follow(sessionId)
  await noSender.push(live(0, 'turn/start', { turn: 1 }))
  await noSender.push(live(1, 'approval/asked', { id: 'p', toolName: 'ops_bash' }))
  await drain()
  expect(noSender.calls).toHaveLength(0)
  expect(noSender.notifier.history().map(outcome => outcome.kind === 'suppressed' ? outcome.reason : outcome.kind)).toEqual(['no-sender'])
  await noSender.notifier.close()
})

it('a completion is pushed once after its quiet window; an automatic continuation cancels it', async () => {
  const { notifier, calls, push } = await world()
  notifier.follow(sessionId)
  await push(live(0, 'turn/start', { turn: 1 }))
  await push(live(1, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))
  // The goal auto-continues inside the window: no completion is pushed for this round.
  await push(live(2, 'turn/start', { turn: 2 }))
  await new Promise(resolve => setTimeout(resolve, 120))
  await drain()
  expect(calls).toHaveLength(0)
  // The final round ends and stays quiet: exactly one completion notification.
  await push(live(3, 'turn/end', { turn: 2, reason: { kind: 'completed' } }))
  await new Promise(resolve => setTimeout(resolve, 120))
  await drain()
  expect(calls).toHaveLength(1)
  expect(calls[0]!.body.payload.notification.title).toBe('DSH 任务已完成')
  const outcomes = notifier.history().map((outcome: NotifyOutcome) => outcome.kind)
  expect(outcomes.filter(kind => kind === 'accepted')).toEqual(['accepted'])
  await notifier.close()
})
